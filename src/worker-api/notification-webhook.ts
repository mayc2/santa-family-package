import { verifyResendWebhook } from "../providers/resend-webhook";
import { createOperationsService } from "../operations/runtime";
import { errorResponse, HttpError, jsonResponse, readBoundedBody } from "./http";

export async function handleNotificationWebhook(request: Request, env: AdultApiEnv): Promise<Response> {
  try {
    if (request.method !== "POST") throw new HttpError(404, "not_found", "This route was not found.");
    const secret: unknown = Reflect.get(env, "RESEND_WEBHOOK_SECRET");
    if (typeof secret !== "string") throw new HttpError(503, "webhook_unconfigured", "This endpoint is unavailable.");
    const event = await verifyResendWebhook(await readBoundedBody(request, 256 * 1024), request.headers, secret, Date.now());
    if (!event) throw new HttpError(400, "event_unverified", "The event could not be verified.");
    const result = await createOperationsService(env).recordVerifiedNotificationEvent({ provider: "resend", eventId: event.eventId,
      eventHash: event.eventHash, actionKey: event.actionKey, providerRef: event.providerRef, state: event.state });
    if (result === "rejected") throw new HttpError(409, "event_conflict", "The event could not be reconciled.");
    return jsonResponse({ received: true });
  } catch (error) { return errorResponse(error); }
}
