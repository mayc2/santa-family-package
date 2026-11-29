const ADULT_PAGES = new Set(["/", "/account", "/order", "/helper", "/checkout/fixture", "/checkout/return", "/checkout/cancel", "/privacy", "/terms"]);
const FILES = new Set(["/app.js", "/styles.css"]);
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; media-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'";

/** API misses never fall back to a successful HTML document. */
export async function staticAsset(request: Request, binding: Fetcher, surface: "adult" | "viewer"): Promise<Response | null> {
  if (!["GET", "HEAD"].includes(request.method)) return null;
  const url = new URL(request.url);
  const page = surface === "adult" ? ADULT_PAGES.has(url.pathname) : url.pathname === "/";
  if (!page && !FILES.has(url.pathname)) return null;
  const assetUrl = new URL(page ? "/index.html" : url.pathname, url.origin);
  // Query strings and browser credentials are not forwarded to the static asset store.
  const response = await binding.fetch(new Request(assetUrl, { method: request.method }));
  if (response.status !== 200) return new Response(null, { status: 503, headers: { "Cache-Control": "no-store" } });
  const headers = new Headers(response.headers);
  headers.set("Content-Security-Policy", CSP);
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Cross-Origin-Resource-Policy", "same-origin");
  headers.set("Cross-Origin-Opener-Policy", "same-origin");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()");
  headers.set("Cache-Control", page ? "private, no-store" : "public, max-age=300");
  headers.set("X-Robots-Tag", "noindex, noarchive");
  if (url.protocol === "https:") headers.set("Strict-Transport-Security", "max-age=31536000");
  return new Response(request.method === "HEAD" ? null : response.body, { status: 200, headers });
}
