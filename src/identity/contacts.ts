import { normalizeAdultEmail, validOpaqueInput } from "./crypto";

interface ContactKey { readonly version: string; readonly secret: string }
export interface AdultContactOptions {
  readonly db: D1Database;
  readonly currentKey: ContactKey;
  readonly previousKeys?: readonly ContactKey[];
  readonly clock?: () => number;
  readonly observe?: (event: "encrypted" | "removed" | "decryption_failed") => void;
}
export interface AdultContact {
  readonly email: string;
  readonly remindersAllowed: boolean;
  readonly mailboxVerifiedAt: number | null;
}
interface ContactRow {
  buyer_ref: string; schema_version: number; key_version: string | null; ciphertext: string | null;
  nonce: string | null; reminders_allowed: number; verified_at: number | null; deleted_at: number | null;
}

function bytes(hex: string, length?: number): Uint8Array<ArrayBuffer> | null {
  if (typeof hex !== "string" || hex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(hex) || (length !== undefined && hex.length !== length * 2)) return null;
  return Uint8Array.from(hex.match(/../g) ?? [], value => Number.parseInt(value, 16));
}
function hex(data: ArrayBuffer | Uint8Array): string {
  const value = data instanceof Uint8Array ? data : new Uint8Array(data);
  return [...value].map(byte => byte.toString(16).padStart(2, "0")).join("");
}
function aad(buyerRef: string, keyVersion: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(new TextEncoder().encode(JSON.stringify(["santa-adult-contact", 1, buyerRef, keyVersion])));
}

/** Adult addresses only. Plaintext leaves this module solely for a server-owned transport. */
export class AdultContactStore {
  private readonly keys = new Map<string, Promise<CryptoKey>>();

  constructor(private readonly options: AdultContactOptions) {
    const configured = [options.currentKey, ...(options.previousKeys ?? [])];
    if (configured.length > 4) throw new Error("contact_key_configuration_invalid");
    for (const key of configured) {
      const secret = bytes(key.secret, 32);
      if (!secret || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/.test(key.version) || this.keys.has(key.version)) throw new Error("contact_key_configuration_invalid");
      this.keys.set(key.version, crypto.subtle.importKey("raw", secret, "AES-GCM", false, ["encrypt", "decrypt"]));
    }
  }

  private now(): number {
    const now = (this.options.clock ?? Date.now)();
    if (!Number.isSafeInteger(now) || now < 0) throw new Error("contact_clock_invalid");
    return now;
  }

  private observe(event: "encrypted" | "removed" | "decryption_failed"): void {
    try { this.options.observe?.(event); } catch { /* An observation cannot change a privacy action. */ }
  }

  /** Updates preserve preference and verification state. A tombstone requires explicit authorized restoration. */
  async put(input: { buyerRef: string; email: string; restoreDeleted?: boolean }): Promise<boolean> {
    if (!validOpaqueInput(input.buyerRef, 128)) return false;
    const email = normalizeAdultEmail(input.email);
    if (!email) return false;
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const version = this.options.currentKey.version;
    const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: aad(input.buyerRef, version), tagLength: 128 },
      await this.keys.get(version)!, new TextEncoder().encode(email));
    const now = this.now();
    const result = await this.options.db.prepare(`INSERT INTO adult_contacts
      (buyer_ref, key_version, ciphertext, nonce, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(buyer_ref) DO UPDATE SET key_version = excluded.key_version, ciphertext = excluded.ciphertext,
        nonce = excluded.nonce, updated_at = excluded.updated_at, deleted_at = NULL
      WHERE adult_contacts.deleted_at IS NULL OR ? = 1`)
      .bind(input.buyerRef, version, hex(ciphertext), hex(nonce), now, now, input.restoreDeleted === true ? 1 : 0).run();
    if (result.meta.changes === 1) this.observe("encrypted");
    return result.meta.changes === 1;
  }

  async get(buyerRef: string): Promise<AdultContact | null> {
    if (!validOpaqueInput(buyerRef, 128)) return null;
    const row = await this.options.db.withSession("first-primary").prepare("SELECT * FROM adult_contacts WHERE buyer_ref = ? AND deleted_at IS NULL").bind(buyerRef).first<ContactRow>();
    if (!row || row.schema_version !== 1 || !row.key_version || !row.ciphertext || !row.nonce) return null;
    const key = this.keys.get(row.key_version);
    const nonce = bytes(row.nonce, 12);
    const ciphertext = bytes(row.ciphertext);
    if (!key || !nonce || !ciphertext || ciphertext.length > 512) {
      this.observe("decryption_failed");
      return null;
    }
    try {
      const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: nonce, additionalData: aad(buyerRef, row.key_version), tagLength: 128 }, await key, ciphertext);
      const decoded = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(plaintext);
      const normalized = normalizeAdultEmail(decoded);
      if (!normalized || normalized !== decoded) throw new Error("contact_plaintext_invalid");
      // Deletion intent must win if it committed while decryption was in flight.
      const current = await this.options.db.withSession("first-primary").prepare(
        "SELECT reminders_allowed, verified_at FROM adult_contacts WHERE buyer_ref = ? AND deleted_at IS NULL AND ciphertext = ? AND nonce = ?",
      ).bind(buyerRef, row.ciphertext, row.nonce).first<{ reminders_allowed: number; verified_at: number | null }>();
      return current ? { email: normalized, remindersAllowed: current.reminders_allowed === 1, mailboxVerifiedAt: current.verified_at } : null;
    } catch {
      this.observe("decryption_failed");
      return null;
    }
  }

  async reminderPreference(buyerRef: string): Promise<boolean | null> {
    const row = await this.options.db.withSession("first-primary").prepare("SELECT reminders_allowed FROM adult_contacts WHERE buyer_ref = ? AND deleted_at IS NULL").bind(buyerRef).first<{ reminders_allowed: number }>();
    return row ? row.reminders_allowed === 1 : null;
  }

  async setRemindersAllowed(buyerRef: string, allowed: boolean): Promise<boolean> {
    if (!validOpaqueInput(buyerRef, 128) || typeof allowed !== "boolean") return false;
    const result = await this.options.db.prepare("UPDATE adult_contacts SET reminders_allowed = ?, updated_at = ? WHERE buyer_ref = ? AND deleted_at IS NULL")
      .bind(Number(allowed), this.now(), buyerRef).run();
    return result.meta.changes === 1;
  }

  /** Called only after successful mailbox verification, not merely payment or a typed email. */
  async markMailboxVerified(buyerRef: string): Promise<void> {
    const now = this.now();
    await this.options.db.prepare("UPDATE adult_contacts SET verified_at = ?, updated_at = ? WHERE buyer_ref = ? AND deleted_at IS NULL").bind(now, now, buyerRef).run();
  }

  /** A durable tombstone prevents a racing ordinary checkout update from reviving the contact. */
  async remove(buyerRef: string): Promise<void> {
    const now = this.now();
    await this.options.db.prepare(`INSERT INTO adult_contacts
      (buyer_ref, reminders_allowed, created_at, updated_at, deleted_at) VALUES (?, 0, ?, ?, ?)
      ON CONFLICT(buyer_ref) DO UPDATE SET key_version = NULL, ciphertext = NULL, nonce = NULL,
      reminders_allowed = 0, verified_at = NULL, deleted_at = excluded.deleted_at, updated_at = excluded.updated_at`)
      .bind(buyerRef, now, now, now).run();
    this.observe("removed");
  }
}
