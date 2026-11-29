import type { EmailProvider, NotificationCommand, ProviderOutcome, ProviderUsage } from "./contracts";
import type { ProviderFetch } from "./http";
import { readBoundedJson } from "./http";
import { failed, validActionKey } from "./shared";
import { notificationActionTag } from "./resend-webhook";

export type RecipientResolver = (recipientId: string) => Promise<string | null>;

export interface EmailConfiguration {
  apiKey: string;
  from: string;
  adultOrigin: string;
  costUpperBoundMicros: number;
}

const PURPOSES = new Set<NotificationCommand["purpose"]>(["access", "ready", "refund", "reminder", "retention_notice", "access_expiry", "otp"]);

function mailbox(value: unknown): value is string {
  return typeof value === "string" && value.length <= 254 && /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,63}$/.test(value);
}

function template(command: NotificationCommand, origin: string): { subject: string; text: string } {
  const portal = `${origin}/account`;
  const messages: Record<Exclude<NotificationCommand["purpose"], "otp">, { subject: string; text: string }> = {
    access: { subject: "Your family package", text: `Your family package is available in your adult account. Finish the checklist there when you are ready.\n\n${portal}` },
    ready: { subject: "Your family package is ready", text: `Your family package is ready. Open your adult account to review the files and create a separate presentation link.\n\n${portal}` },
    refund: { subject: "An update about your family package", text: `There is a refund update in your adult account. Your account shows the confirmed payment status.\n\n${portal}` },
    reminder: { subject: "Your checklist is waiting", text: `You can finish your saved checklist in your adult account. Production starts after you submit the completed checklist.\n\n${portal}` },
    retention_notice: { subject: "An update about your saved checklist", text: `Saved personalization is scheduled for removal under the retention policy. Your paid entitlement remains resumable. Sign in for the dates and details.\n\n${portal}` },
    access_expiry: { subject: "Your package access ends soon", text: `Your family package is approaching its original access expiry date. Sign in to check the exact date and download the files you want to keep. Corrections and new sharing links do not extend the original access window.\n\n${portal}` },
  };
  if (command.purpose === "otp") return { subject: "Your sign-in code", text: `Your sign-in code is ${command.otpCode}. Enter it on the page where you requested it. Do not share this code. If you did not request it, you can ignore this email.` };
  return messages[command.purpose];
}

/** One request per call. Durable notification deduplication belongs to the ledger. */
export class ResendEmailProvider implements EmailProvider {
  constructor(private readonly configuration: EmailConfiguration, private readonly resolveRecipient: RecipientResolver, private readonly fetcher: ProviderFetch = fetch) {}

  async send(command: NotificationCommand): Promise<ProviderOutcome<{ state: "accepted" }>> {
    if (!validActionKey(command.idempotencyKey) || !validActionKey(command.recipientId)
      || !PURPOSES.has(command.purpose)
      || (command.purpose === "otp" ? !/^\d{6}$/.test(command.otpCode ?? "") : command.otpCode !== undefined)) return failed("invalid_request");
    let recipient: string | null;
    try { recipient = await this.resolveRecipient(command.recipientId); }
    catch { return failed("unavailable", true); }
    if (!mailbox(recipient)) return failed("invalid_request");
    const usage: ProviderUsage = { units: 1, unit: "request", costUsdMicros: this.configuration.costUpperBoundMicros, certainty: "upper_bound" };
    try {
      const response = await this.fetcher("https://api.resend.com/emails", {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(30_000),
        headers: { authorization: `Bearer ${this.configuration.apiKey}`, "content-type": "application/json", "idempotency-key": command.idempotencyKey },
        body: JSON.stringify({ from: this.configuration.from, to: [recipient], ...template(command, this.configuration.adultOrigin),
          tags: [{ name: "action_key", value: notificationActionTag(command.idempotencyKey) }] }),
      });
      if (response.status === 429) { await response.body?.cancel(); return failed("rate_limited", true); }
      if (response.status === 409) { await response.body?.cancel(); return failed("idempotency_conflict"); }
      if (response.status === 401 || response.status === 403) { await response.body?.cancel(); return failed("not_configured"); }
      if (response.status >= 500) { await response.body?.cancel(); return { status: "unknown", code: "response_unverified", reconcileRequired: true, usage }; }
      if (!response.ok) { await response.body?.cancel(); return failed("rejected"); }
      const body = await readBoundedJson(response, 8_192);
      const id = body && typeof body === "object" && "id" in body ? body.id : null;
      if (typeof id !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id)) {
        return { status: "unknown", code: "response_unverified", reconcileRequired: true, usage };
      }
      return { status: "accepted", reference: id, value: { state: "accepted" }, usage, replayed: false };
    } catch { return { status: "unknown", code: "timeout", reconcileRequired: true, usage }; }
  }
}

/** Configuration checks do not make a network call or prevent existing session reads. */
export function createEmailProvider(environment: object, resolveRecipient: RecipientResolver, fetcher: ProviderFetch = fetch): EmailProvider {
  const env = environment as Record<string, unknown>;
  let origin: URL;
  try { origin = new URL(String(env.ADULT_ORIGIN)); }
  catch { return { send: async () => failed("not_configured") }; }
  const cost = Number(env.EMAIL_COST_UPPER_BOUND_MICROS);
  if (!["staging", "production"].includes(String(env.APP_MODE))
    || typeof env.EMAIL_APPROVAL_VERSION !== "string" || !env.EMAIL_APPROVAL_VERSION.trim()
    || env.EMAIL_TRACKING_DISABLED !== "true"
    || typeof env.RESEND_API_KEY !== "string" || !/^re_[A-Za-z0-9_-]{8,}$/.test(env.RESEND_API_KEY)
    || !mailbox(env.EMAIL_FROM)
    || origin.protocol !== "https:" || origin.username || origin.password || origin.pathname !== "/" || origin.search || origin.hash
    || !Number.isSafeInteger(cost) || cost <= 0) return { send: async () => failed("not_configured") };
  return new ResendEmailProvider({ apiKey: env.RESEND_API_KEY, from: env.EMAIL_FROM, adultOrigin: origin.origin, costUpperBoundMicros: cost }, resolveRecipient, fetcher);
}
