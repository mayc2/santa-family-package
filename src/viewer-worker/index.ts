import { tracing } from "cloudflare:workers";
import { observeRequest } from "../observability/index";
import { classifyRoute } from "../observability/routes";
import { staticAsset } from "../static-assets";

const headers = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, noarchive",
};

export default {
  async fetch(request, env): Promise<Response> {
    const isHealth =
      new URL(request.url).pathname === "/health" &&
      (request.method === "GET" || request.method === "HEAD");

    return observeRequest(
      {
        service: "viewer",
        route: classifyRoute(new URL(request.url).pathname),
        method: request.method,
        tracing,
      },
      async () => {
        if (new URL(request.url).pathname.startsWith("/api/presentation")) return env.PRESENTATION.fetch(request);
        const asset = await staticAsset(request, env.ASSETS, "viewer");
        if (asset) return asset;
        const body = isHealth
          ? { status: "ok", service: "viewer" }
          : { error: "not_found" };

        return new Response(
          request.method === "HEAD" ? null : JSON.stringify(body),
          { status: isHealth ? 200 : 404, headers },
        );
      },
    );
  },
} satisfies ExportedHandler<ViewerEnv>;
