import { tracing } from "cloudflare:workers";
import { observeRequest } from "../observability/index";

const headers = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, noarchive",
};

export default {
  async fetch(request): Promise<Response> {
    const isHealth =
      new URL(request.url).pathname === "/health" &&
      (request.method === "GET" || request.method === "HEAD");

    return observeRequest(
      {
        service: "adult-api",
        route: isHealth ? "health" : "not-found",
        method: request.method,
        tracing,
      },
      async () => {
        const body = isHealth
          ? { status: "ok", service: "adult-api" }
          : { error: "not_found" };

        return new Response(
          request.method === "HEAD" ? null : JSON.stringify(body),
          { status: isHealth ? 200 : 404, headers },
        );
      },
    );
  },
} satisfies ExportedHandler<AdultApiEnv>;
