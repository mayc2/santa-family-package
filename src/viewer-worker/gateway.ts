import { WorkerEntrypoint } from "cloudflare:workers";
import { OrderLedger } from "../storage/index";
import { loadRuntimeConfiguration } from "../runtime-config";
import { createIdentityService, requireAccessiblePackage, serveAuthorizedAsset, accessExpiresAt, type ServiceOverrides } from "../worker-api/services";
import { boundedString, cookieValue, errorResponse, HttpError, jsonResponse, readJsonObject, requireOrigin, sessionCookie, sessionCookieName } from "../worker-api/http";
import type { ArtifactKind } from "../domain/order-types";
import { trafficFrozen } from "../operations/runtime";

/** This named service entrypoint is reachable only by the viewer's service binding. */
export class PresentationGateway extends WorkerEntrypoint<AdultApiEnv> {
  override fetch(request: Request): Promise<Response> { return handlePresentationRequest(request, this.env); }
}

export async function handlePresentationRequest(request: Request, env: AdultApiEnv, overrides: ServiceOverrides = {}): Promise<Response> {
  try {
    if (await trafficFrozen(env)) throw new HttpError(503, "maintenance", "This page is temporarily unavailable.");
    const config = loadRuntimeConfiguration(env);
    const url = new URL(request.url);
    if (url.origin !== config.viewerOrigin) throw new HttpError(404, "not_found", "This page is not available.");
    const now = (overrides.clock ?? Date.now)();
    const identity = createIdentityService(env, overrides);
    if (url.pathname === "/api/presentation/redeem" && request.method === "POST") {
      requireOrigin(request, config.viewerOrigin);
      const body = await readJsonObject(request, 512);
      if (Object.keys(body).some(key => key !== "token")) throw new HttpError(400, "invalid_request", "This invitation could not be opened.");
      const token = boundedString(body.token, "invitation", 64);
      // A preview or scanner GET never consumes the capability.
      const grant = await identity.redeemViewer({ token, clientKey: config.mode === "synthetic" ? "synthetic-viewer" : (request.headers.get("cf-connecting-ip") ?? "unknown-client"),
        origin: request.headers.get("origin"), method: request.method });
      if (!grant || grant.principal.role !== "viewer") throw new HttpError(403, "invitation_unavailable", "This invitation is unavailable. Ask the adult who shared it for a new link.");
      await requireAccessiblePackage(env, grant.principal.orderId, now);
      return jsonResponse({ opened: true }, 200, {
        "Set-Cookie": sessionCookie("viewer", grant.token, (grant.expiresAt - now) / 1000, new URL(config.viewerOrigin).protocol === "https:"),
      });
    }
    const isManifest = url.pathname === "/api/presentation" && request.method === "GET";
    const assetPath = /^\/api\/presentation\/assets\/([1-4])\/(letter_pdf|certificate_pdf|audio_mp3)$/.exec(url.pathname);
    if (!isManifest && !(assetPath && ["GET", "HEAD"].includes(request.method))) throw new HttpError(404, "not_found", "This page is not available.");
    const token = cookieValue(request, sessionCookieName("viewer", new URL(config.viewerOrigin).protocol === "https:"));
    const principal = token ? await identity.authenticateSession({ token, audience: "viewer" }) : null;
    if (!principal || principal.role !== "viewer") throw new HttpError(401, "invitation_required", "Open the invitation shared with you.");
    if (assetPath) return serveAuthorizedAsset(request, env, principal.orderId, Number(assetPath[1]), assetPath[2] as ArtifactKind, now);
    const order = await requireAccessiblePackage(env, principal.orderId, now);
    const ledger = new OrderLedger(env.ORDER_DB);
    const revision = await ledger.getRevision(order.activeRevisionId!);
    if (!revision?.payload) throw new HttpError(404, "package_unavailable", "This package is not available.");
    // This response deliberately has no purchaser identity, price, billing, or internal object paths.
    return jsonResponse({ title: "A special delivery from the North Pole", expiresAt: accessExpiresAt(order),
      children: revision.payload.children.map((child, index) => ({ slot: index + 1, displayName: child.displayName,
        letterUrl: `/api/presentation/assets/${index + 1}/letter_pdf`,
        certificateUrl: `/api/presentation/assets/${index + 1}/certificate_pdf`,
        audioUrl: `/api/presentation/assets/${index + 1}/audio_mp3`,
      })),
    });
  } catch (error) { return errorResponse(error); }
}
