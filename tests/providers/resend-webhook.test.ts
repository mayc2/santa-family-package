import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { notificationActionTag, verifyResendWebhook, verifySvixSignature } from "../../src/providers/resend-webhook";

const now = 1_800_000_000_000;
const secret = `whsec_${Buffer.from("synthetic-fixture-signing-secret").toString("base64")}`;
function signed(raw: string, patch: Record<string, string> = {}): Headers {
  const id = "msg_fixture_1";
  const timestamp = String(now / 1_000);
  const signature = createHmac("sha256", Buffer.from(secret.slice(6), "base64")).update(`${id}.${timestamp}.${raw}`).digest("base64");
  return new Headers({ "svix-id": id, "svix-timestamp": timestamp, "svix-signature": `v1,${signature}`, ...patch });
}
const payload = () => JSON.stringify({ type: "email.delivered", created_at: new Date(now).toISOString(), data: {
  email_id: "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794", to: ["private-adult@example.invalid"], subject: "private-subject-sentinel",
  tags: { action_key: notificationActionTag("notify_ready:order_fixture:revision_fixture") },
} });

describe("Resend webhook authentication", () => {
  it("matches the published Svix manual-verification test vector", async () => {
    // https://docs.svix.com/receiving/verifying-payloads/how-manual
    const raw = '{"event_type":"ping","data":{"success":true}}';
    const headers = new Headers({ "svix-id": "msg_loFOjxBNrRLzqYUf", "svix-timestamp": "1731705121", "svix-signature": "v1,rAvfW3dJ/X/qxhsaXPOyyCGmRKsaKWcsNccKXlIktD0=" });
    expect(await verifySvixSignature(raw, headers, "whsec_plJ3nmyCDGBKInavdOK15jsl", 1_731_705_121_000)).toBe(true);
  });

  it("returns only bounded operational identifiers after exact-byte authentication", async () => {
    const raw = payload();
    const event = await verifyResendWebhook(raw, signed(raw), secret, now);
    expect(event).toMatchObject({ eventId: "msg_fixture_1", providerRef: "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794", actionKey: "notify_ready:order_fixture:revision_fixture", state: "delivered", occurredAt: now });
    expect(event?.eventHash).toMatch(/^[a-f0-9]{64}$/);
    expect(JSON.stringify(event)).not.toMatch(/private-adult|private-subject|subject|to/);
    expect(await verifyResendWebhook(`${raw} `, signed(raw), secret, now)).toBeNull();
    expect(await verifyResendWebhook(raw, signed(raw, { "svix-id": "msg_altered" }), secret, now)).toBeNull();
    expect(await verifyResendWebhook(raw, signed(raw), secret, now + 301_000)).toBeNull();
  });

  it("supports signature rotation and rejects uncorrelated authenticated payloads", async () => {
    const raw = payload();
    const headers = signed(raw);
    headers.set("svix-signature", `v1,${Buffer.alloc(32).toString("base64")} ${headers.get("svix-signature")}`);
    expect(await verifyResendWebhook(raw, headers, secret, now)).not.toBeNull();
    const unrelated = JSON.stringify({ type: "email.bounced", created_at: new Date(now).toISOString(), data: { email_id: "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794", tags: { action_key: "malformed" } } });
    expect(await verifyResendWebhook(unrelated, signed(unrelated), secret, now)).toBeNull();
    expect(await verifySvixSignature(raw, signed(raw, { "svix-timestamp": `${now / 1000},${now / 1000}` }), secret, now)).toBe(false);
  });
});
