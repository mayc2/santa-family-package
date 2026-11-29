import { tracing } from "cloudflare:workers";
import { observeRequest } from "../observability/index";
import { handleAdultRequest } from "./app";
import { classifyRoute } from "../observability/routes";
import { createOperationsService, runScheduledOperations, trafficFrozen } from "../operations/runtime";
import { staticAsset } from "../static-assets";
import { handleOperatorRequest } from "./operator";
import { handleNotificationWebhook } from "./notification-webhook";
import { OrderLedger } from "../storage/index";
import { verifyDeliveryDefect } from "../operations/delivery";
import { handleMonitorRequest } from "./monitor";
export { FamilyFulfillment } from "../fulfillment/workflow";
export { PresentationGateway } from "../viewer-worker/gateway";

const headers = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Robots-Tag": "noindex, noarchive",
};

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const isHealth =
      new URL(request.url).pathname === "/health" &&
      (request.method === "GET" || request.method === "HEAD");

    return observeRequest(
      {
        service: "adult-api",
        route: classifyRoute(new URL(request.url).pathname),
        method: request.method,
        tracing,
      },
      async () => {
        const path = new URL(request.url).pathname;
        if (path === "/api/monitor/heartbeat") return handleMonitorRequest(request, env);
        if (path.startsWith("/api/operator/")) return handleOperatorRequest(request, env);
        if (await trafficFrozen(env)) return new Response(request.method === "HEAD" ? null : JSON.stringify({ error: "maintenance" }), { status: 503, headers });
        if (path === "/api/webhooks/resend") return handleNotificationWebhook(request, env);
        if (path.startsWith("/api/")) return handleAdultRequest(request, env, ctx, {
          verifyDeliveryDefect: ({orderId}) => verifyDeliveryDefect(env, orderId, {requested:true}),
          async requestContentDeletion({ orderId }) {
            const order = await new OrderLedger(env.ORDER_DB).getOrder(orderId);
            if (!order) return { status: "rejected" };
            return createOperationsService(env).requestDeletion({ orderId, scope: order.latestRevisionId === null ? "draft" : "content" });
          },
        });
        const asset = await staticAsset(request, env.ASSETS, "adult");
        if (asset) return asset;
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
  async scheduled(controller, env): Promise<void> {
    await runScheduledOperations(env, controller.scheduledTime);
  },
} satisfies ExportedHandler<AdultApiEnv>;
