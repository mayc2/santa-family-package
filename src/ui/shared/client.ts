export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); this.name = "ApiError"; }
}

export type BrowserFetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

/** Session and CSRF credentials remain in cookies and this page's memory. */
export class ApiClient {
  private csrfToken: string | null = null;
  constructor(private readonly fetcher: BrowserFetch = fetch) {}

  setCsrfToken(token: string | null): void { this.csrfToken = token; }

  async get<T>(path: string): Promise<T> { return this.request<T>(path, "GET"); }

  async mutate<T>(path: string, body: unknown, method: "POST" | "PATCH" = "POST"): Promise<T> {
    return this.request<T>(path, method, body);
  }

  private async request<T>(path: string, method: "GET" | "POST" | "PATCH", body?: unknown): Promise<T> {
    if (!/^\/api\/[A-Za-z0-9_/?=&%:.-]+$/.test(path) || path.includes("..") || path.includes("//")) throw new ApiError(0, "invalid_route", "This request could not be opened.");
    const headers: Record<string, string> = { accept: "application/json" };
    if (method !== "GET") {
      headers["content-type"] = "application/json";
      if (this.csrfToken) headers["x-csrf-token"] = this.csrfToken;
    }
    let response: Response;
    try {
      response = await this.fetcher(path, {
        method, credentials: "same-origin", mode: "same-origin", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
        signal: AbortSignal.timeout(method === "GET" ? 15_000 : 45_000), headers,
        ...(method === "GET" ? {} : { body: JSON.stringify(body) }),
      });
    } catch { throw new ApiError(0, "connection_unconfirmed", "We could not confirm the result. Check the current status before trying again."); }
    let data: unknown;
    try {
      if (!response.headers.get("content-type")?.includes("application/json")) throw new Error("unexpected_response");
      const text = await response.text();
      if (text.length > 256_000) throw new Error("response_too_large");
      data = JSON.parse(text);
    } catch { throw new ApiError(response.status, "unconfirmed_response", "We could not confirm the result. Reload the current status."); }
    if (!response.ok) {
      const error = data as { error?: unknown; message?: unknown } | null;
      throw new ApiError(response.status, typeof error?.error === "string" ? error.error.slice(0, 80) : "request_failed",
        typeof error?.message === "string" ? error.message.slice(0, 500) : "This request could not be completed.");
    }
    return data as T;
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : "Something went wrong. Your last saved details are safe; reload the current status.";
}

export function takeFragment(location: Pick<Location, "hash" | "pathname" | "search">, history: Pick<History, "replaceState">): string | null {
  const raw = location.hash.slice(1);
  if (location.hash) history.replaceState(null, "", `${location.pathname}${location.search}`);
  return /^[A-Za-z0-9_-]{32,256}$/.test(raw) ? raw : null;
}

export function safeLocalAsset(path: string): string | null {
  return /^\/api\/(?:orders\/[A-Za-z0-9_.:-]{1,128}|presentation)\/assets\/[1-4]\/(?:letter_pdf|certificate_pdf|audio_mp3)$/.test(path) ? path : null;
}

export function safeNavigation(value: string, origin: string, checkout = false): string | null {
  try {
    const url = new URL(value, origin);
    if (url.username || url.password) return null;
    if (url.origin === origin && ["http:", "https:"].includes(url.protocol)) return `${url.pathname}${url.search}${url.hash}`;
    return checkout && url.protocol === "https:" && url.hostname === "checkout.stripe.com" && !url.port ? url.href : null;
  } catch { return null; }
}
