import { sha256, validActionKey } from "./shared";

export interface VerifiedNotificationEvent {
  eventId: string;
  eventHash: string;
  providerRef: string;
  actionKey: string;
  state: "delivered" | "bounced";
  occurredAt: number;
}

export function notificationActionTag(actionKey: string): string {
  if (!validActionKey(actionKey)) throw new Error("invalid_notification_key");
  return btoa(actionKey).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function decodeActionTag(value: unknown): string | null {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{2,214}$/.test(value)) return null;
  try {
    const key = atob(value.replaceAll("-", "+").replaceAll("_", "/"));
    return validActionKey(key) && notificationActionTag(key) === value ? key : null;
  } catch { return null; }
}

/** Svix signs id.timestamp.rawBody; event replay protection is a durable inbox concern. */
export async function verifySvixSignature(rawBody: string, headers: Headers, secret: string, nowMs: number): Promise<boolean> {
  const id = headers.get("svix-id");
  const timestamp = headers.get("svix-timestamp");
  const signatures = headers.get("svix-signature");
  if (!id || !/^[A-Za-z0-9_-]{1,128}$/.test(id) || !timestamp || !/^\d{1,12}$/.test(timestamp)
    || !Number.isFinite(nowMs) || Math.abs(nowMs / 1000 - Number(timestamp)) > 300
    || !signatures || signatures.length > 2_048 || new TextEncoder().encode(rawBody).length > 256 * 1024
    || !/^whsec_[A-Za-z0-9+/]{24,128}={0,2}$/.test(secret)) return false;
  const candidates = signatures.trim().split(/\s+/);
  if (candidates.length > 8) return false;
  try {
    const bytes = Uint8Array.from(atob(secret.slice(6)), (char) => char.charCodeAt(0));
    if (bytes.length < 16 || bytes.length > 96) return false;
    const key = await crypto.subtle.importKey("raw", bytes, { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const payload = new TextEncoder().encode(`${id}.${timestamp}.${rawBody}`);
    const checks = await Promise.all(candidates.map(async (candidate) => {
      if (!/^v1,[A-Za-z0-9+/]{43}=?$/.test(candidate)) return false;
      const signature = Uint8Array.from(atob(candidate.slice(3)), (char) => char.charCodeAt(0));
      return crypto.subtle.verify("HMAC", key, signature, payload);
    }));
    return checks.some(Boolean);
  } catch { return false; }
}

/** No address, subject, body, bounce explanation, or arbitrary provider metadata escapes this parser. */
export async function verifyResendWebhook(rawBody: string, headers: Headers, secret: string, nowMs: number): Promise<VerifiedNotificationEvent | null> {
  if (!await verifySvixSignature(rawBody, headers, secret, nowMs)) return null;
  try {
    const event = JSON.parse(rawBody) as { type?: unknown; created_at?: unknown; data?: { email_id?: unknown; tags?: { action_key?: unknown } } };
    if (event.type !== "email.delivered" && event.type !== "email.bounced") return null;
    const providerRef = event.data?.email_id;
    const actionKey = decodeActionTag(event.data?.tags?.action_key);
    const occurredAt = typeof event.created_at === "string" ? Date.parse(event.created_at) : NaN;
    if (typeof providerRef !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(providerRef)
      || !actionKey || !Number.isSafeInteger(occurredAt) || occurredAt < 0 || occurredAt > nowMs + 300_000) return null;
    return { eventId: headers.get("svix-id")!, eventHash: await sha256(rawBody), providerRef, actionKey,
      state: event.type === "email.delivered" ? "delivered" : "bounced", occurredAt };
  } catch { return null; }
}
