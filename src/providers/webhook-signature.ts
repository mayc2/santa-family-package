const encoder = new TextEncoder();

/** Verify the signature over the exact raw body before attempting JSON parsing. */
export async function verifyWebhookSignature(
  rawBody: string,
  header: string,
  secret: string,
  nowMs: number,
  toleranceSeconds = 300,
): Promise<boolean> {
  if (!secret || !Number.isFinite(nowMs) || !Number.isInteger(toleranceSeconds) || toleranceSeconds < 1 || toleranceSeconds > 300
    || encoder.encode(rawBody).length > 256 * 1024 || header.length > 2_048) return false;
  const entries = header.split(",").map((entry) => entry.trim().split("="));
  const timestamps = entries.filter(([key]) => key === "t");
  const timestamp = timestamps[0]?.[1];
  if (timestamps.length !== 1 || !timestamp || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > toleranceSeconds) return false;
  const signatures = entries.filter(([key, value]) => key === "v1" && value && /^[a-f0-9]{64}$/i.test(value)).map(([, value]) => value!);
  if (!signatures.length || signatures.length > 8) return false;
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
  const payload = encoder.encode(`${timestamp}.${rawBody}`);
  const matches = await Promise.all(signatures.map((signature) => {
    const bytes = Uint8Array.from(signature.match(/../g)!, (pair) => Number.parseInt(pair, 16));
    return crypto.subtle.verify("HMAC", key, bytes, payload);
  }));
  return matches.some(Boolean);
}

export async function signFixtureWebhook(rawBody: string, secret: string, nowMs: number): Promise<string> {
  const timestamp = Math.floor(nowMs / 1000);
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(`${timestamp}.${rawBody}`)));
  return `t=${timestamp},v1=${Array.from(signature, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}
