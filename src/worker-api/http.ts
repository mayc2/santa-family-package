export class HttpError extends Error {
  constructor(readonly status: number, readonly code: string, readonly publicMessage: string) {
    super(code);
    this.name = "HttpError";
  }
}

export const PRIVATE_HEADERS = {
  "Cache-Control": "private, no-store",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, noarchive",
  "Cross-Origin-Resource-Policy": "same-origin",
};

export function jsonResponse(body: unknown, status = 200, extraHeaders?: HeadersInit): Response {
  const headers = new Headers(PRIVATE_HEADERS);
  headers.set("Content-Type", "application/json; charset=utf-8");
  new Headers(extraHeaders).forEach((value, key) => headers.set(key, value));
  return new Response(JSON.stringify(body), { status, headers });
}

export function errorResponse(error: unknown): Response {
  if (error instanceof HttpError) return jsonResponse({ error: error.code, message: error.publicMessage }, error.status);
  return jsonResponse({ error: "internal_error", message: "Something went wrong. Please try again." }, 500);
}

/** Read before parsing; neither a missing nor a dishonest Content-Length bypasses the limit. */
export async function readBoundedBody(request: Request, maximumBytes = 16_384): Promise<string> {
  const declared = request.headers.get("content-length");
  if (declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maximumBytes)) {
    throw new HttpError(413, "request_too_large", "This request is too large.");
  }
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maximumBytes) {
        await reader.cancel();
        throw new HttpError(413, "request_too_large", "This request is too large.");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes); }
  catch { throw new HttpError(400, "invalid_encoding", "Use valid UTF-8 text."); }
}

export async function readJsonObject(request: Request, maximumBytes = 16_384): Promise<Record<string, unknown>> {
  if (request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase() !== "application/json") {
    throw new HttpError(415, "json_required", "Send this request as JSON.");
  }
  let value: unknown;
  try { value = JSON.parse(await readBoundedBody(request, maximumBytes)); }
  catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "invalid_json", "The request could not be read.");
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "object_required", "The request must be an object.");
  }
  return value as Record<string, unknown>;
}

export function requireOrigin(request: Request, expectedOrigin: string): void {
  if (request.headers.get("origin") !== expectedOrigin) {
    throw new HttpError(403, "origin_denied", "Open this page directly and try again.");
  }
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite === "cross-site") throw new HttpError(403, "origin_denied", "Open this page directly and try again.");
}

export function boundedString(value: unknown, field: string, maximum = 128): string {
  if (typeof value !== "string" || value.length === 0 || value.length > maximum || /[\u0000-\u001f\u007f]/.test(value)) {
    throw new HttpError(400, "invalid_field", `Check the ${field} field.`);
  }
  return value;
}

export function integerField(value: unknown, field: string, minimum = 0, maximum = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new HttpError(400, "invalid_field", `Check the ${field} field.`);
  }
  return value;
}

export function cookieValue(request: Request, name: string): string | undefined {
  const values = request.headers.get("cookie")?.split(";").map(part => part.trim()).filter(part => part.startsWith(`${name}=`)) ?? [];
  if (values.length !== 1) return undefined;
  const value = values[0]?.slice(name.length + 1);
  return value && /^[A-Za-z0-9_-]{16,256}$/.test(value) ? value : undefined;
}

export function sessionCookie(audience: "adult" | "viewer", token: string, maxAgeSeconds: number, secure: boolean): string {
  if (!/^[A-Za-z0-9_-]{16,256}$/.test(token)) throw new HttpError(500, "session_error", "The session could not be created.");
  const name = secure ? `__Host-santa_${audience}` : `santa_${audience}_local`;
  return `${name}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}${secure ? "; Secure" : ""}`;
}

export function sessionCookieName(audience: "adult" | "viewer", secure: boolean): string {
  return secure ? `__Host-santa_${audience}` : `santa_${audience}_local`;
}

export function clearSessionCookie(audience: "adult" | "viewer", secure: boolean): string {
  return `${sessionCookieName(audience, secure)}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${secure ? "; Secure" : ""}`;
}

export async function sha256(value: string | Uint8Array): Promise<string> {
  const data = typeof value === "string" ? new TextEncoder().encode(value) : Uint8Array.from(value);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

export function randomSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
