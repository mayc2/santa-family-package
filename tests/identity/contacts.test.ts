import { env } from "cloudflare:workers";
import { applyD1Migrations } from "cloudflare:test";
import { beforeAll, expect, inject, it } from "vitest";
import { AdultContactStore } from "../../src/identity/contacts";

const NOW = Date.UTC(2026, 10, 28, 12);
function secret(): string {
  return [...crypto.getRandomValues(new Uint8Array(32))].map(value => value.toString(16).padStart(2, "0")).join("");
}
function store(key = secret(), version = "fixture-v1", previousKeys: { version: string; secret: string }[] = []) {
  return new AdultContactStore({ db: env.ORDER_DB, currentKey: { version, secret: key }, previousKeys, clock: () => NOW });
}
async function buyer() {
  const buyerRef = crypto.randomUUID();
  await env.ORDER_DB.prepare("INSERT INTO identity_principals(buyer_ref, created_at) VALUES (?, ?)").bind(buyerRef, NOW).run();
  return buyerRef;
}

beforeAll(async () => { await applyD1Migrations(env.ORDER_DB, inject("migrations")); });

it("stores only authenticated ciphertext and normalizes the adult contact", async () => {
  const contactStore = store();
  const buyerRef = await buyer();
  expect(await contactStore.put({ buyerRef, email: " Fictional.Parent@EXAMPLE.INVALID " })).toBe(true);
  const record = await env.ORDER_DB.prepare("SELECT * FROM adult_contacts WHERE buyer_ref = ?").bind(buyerRef).first<{ ciphertext: string; nonce: string }>();
  expect(record?.nonce).toMatch(/^[a-f0-9]{24}$/);
  expect(JSON.stringify(record)).not.toContain("fictional.parent");
  expect(await contactStore.get(buyerRef)).toEqual({ email: "fictional.parent@example.invalid", remindersAllowed: true, mailboxVerifiedAt: null });
  const oldCiphertext = record?.ciphertext;
  await contactStore.put({ buyerRef, email: "fictional.parent@example.invalid" });
  const repeated = await env.ORDER_DB.prepare("SELECT ciphertext FROM adult_contacts WHERE buyer_ref = ?").bind(buyerRef).first("ciphertext");
  expect(repeated).not.toBe(oldCiphertext);
});

it("rejects swapped buyer ciphertext, wrong keys, and modified nonces without exposing plaintext", async () => {
  const key = secret();
  const contactStore = store(key);
  const first = await buyer();
  const second = await buyer();
  await contactStore.put({ buyerRef: first, email: "left@example.invalid" });
  await contactStore.put({ buyerRef: second, email: "right@example.invalid" });
  await env.ORDER_DB.prepare(`UPDATE adult_contacts SET ciphertext = (SELECT ciphertext FROM adult_contacts WHERE buyer_ref = ?),
    nonce = (SELECT nonce FROM adult_contacts WHERE buyer_ref = ?) WHERE buyer_ref = ?`).bind(first, first, second).run();
  expect(await contactStore.get(second)).toBeNull();
  expect((await contactStore.get(first))?.email).toBe("left@example.invalid");
  expect(await store(secret()).get(first)).toBeNull();
  await env.ORDER_DB.prepare("UPDATE adult_contacts SET nonce = ? WHERE buyer_ref = ?").bind("00".repeat(12), first).run();
  expect(await contactStore.get(first)).toBeNull();
});

it("supports explicit key-version rotation without resetting reminder preference", async () => {
  const oldKey = secret();
  const newKey = secret();
  const original = store(oldKey);
  const buyerRef = await buyer();
  await original.put({ buyerRef, email: "rotation@example.invalid" });
  await original.setRemindersAllowed(buyerRef, false);
  await original.markMailboxVerified(buyerRef);
  const rotated = store(newKey, "fixture-v2", [{ version: "fixture-v1", secret: oldKey }]);
  expect((await rotated.get(buyerRef))?.email).toBe("rotation@example.invalid");
  await rotated.put({ buyerRef, email: "rotation@example.invalid" });
  expect(await rotated.get(buyerRef)).toEqual({ email: "rotation@example.invalid", remindersAllowed: false, mailboxVerifiedAt: NOW });
  expect(await env.ORDER_DB.prepare("SELECT key_version FROM adult_contacts WHERE buyer_ref = ?").bind(buyerRef).first("key_version")).toBe("fixture-v2");
  expect(await original.get(buyerRef)).toBeNull();
});

it("keeps deletion tombstones authoritative under racing updates and missing-row deletion", async () => {
  const contacts = store();
  const buyerRef = await buyer();
  await contacts.put({ buyerRef, email: "privacy@example.invalid" });
  await Promise.all([contacts.put({ buyerRef, email: "privacy@example.invalid" }), contacts.remove(buyerRef)]);
  expect(await contacts.get(buyerRef)).toBeNull();
  expect(await contacts.put({ buyerRef, email: "privacy@example.invalid" })).toBe(false);
  const empty = await buyer();
  await contacts.remove(empty);
  expect(await contacts.put({ buyerRef: empty, email: "first@example.invalid" })).toBe(false);
  expect(await env.ORDER_DB.prepare("SELECT buyer_ref FROM identity_principals WHERE buyer_ref = ?").bind(buyerRef).first()).not.toBeNull();
  expect(await contacts.put({ buyerRef, email: "privacy@example.invalid", restoreDeleted: true })).toBe(true);
  expect(await contacts.get(buyerRef)).toEqual({ email: "privacy@example.invalid", remindersAllowed: false, mailboxVerifiedAt: null });
});

it("does not allow an observation failure to interrupt encryption or erasure", async () => {
  const contacts = new AdultContactStore({ db: env.ORDER_DB, currentKey: { version: "fixture-v1", secret: secret() },
    clock: () => NOW, observe() { throw new Error("synthetic-sensitive-error"); } });
  const buyerRef = await buyer();
  expect(await contacts.put({ buyerRef, email: "fixture@example.invalid" })).toBe(true);
  await contacts.remove(buyerRef);
  expect(await contacts.get(buyerRef)).toBeNull();
});
