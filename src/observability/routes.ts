import type { RouteName } from "./index";
const EXACT: Readonly<Record<string, RouteName>> = {
  "/health": "health", "/api/config": "config", "/api/checkout": "checkout", "/api/checkout/return": "checkout-return",
  "/api/fixtures/checkout/pay": "fixture-payment", "/api/session": "session", "/api/auth/otp/request": "otp-request",
  "/api/auth/otp/verify": "otp-verify", "/api/auth/logout": "logout", "/api/account/orders": "account",
  "/api/helper/claim": "helper", "/api/webhooks/stripe": "payment-webhook", "/api/webhooks/resend": "mail-webhook",
  "/api/presentation/redeem": "viewer-redeem", "/api/presentation": "presentation", "/api/operator/report": "operator",
  "/api/account/rights": "rights", "/api/account/preferences": "preferences",
  "/api/operator/heartbeat":"operator", "/api/operator/admission":"operator", "/api/operator/costs":"operator",
  "/api/operator/exceptions":"operator", "/api/monitor/heartbeat":"monitor",
};
const SUFFIX: Readonly<Record<string, RouteName>> = { "": "order", draft: "draft", submit: "submit", corrections: "correction",
  invitations: "share", presentation: "share", "sharing/revoke": "share", help: "help", refund: "help", authority:"authority" };
/** Never returns a raw URL, ID, query parameter, token, or child-controlled value. */
export function classifyRoute(pathname: string): RouteName {
  if (Object.hasOwn(EXACT, pathname)) return EXACT[pathname]!;
  if (/^\/api\/presentation\/assets\/[1-4]\/(letter_pdf|certificate_pdf|audio_mp3)$/.test(pathname)) return "viewer-download";
  const order = /^\/api\/orders\/[A-Za-z0-9_.:-]{1,128}(?:\/(.*))?$/.exec(pathname);
  if (order) {
    const suffix = order[1] ?? "";
    if (Object.hasOwn(SUFFIX, suffix)) return SUFFIX[suffix]!;
    if (/^assets\/[1-4]\/(letter_pdf|certificate_pdf|audio_mp3)$/.test(suffix)) return "download";
  }
  if (["/", "/account", "/order", "/helper", "/privacy", "/terms", "/checkout/fixture", "/checkout/return", "/checkout/cancel", "/operator"].includes(pathname)) return "page";
  if (["/app.js", "/styles.css"].includes(pathname)) return "asset";
  return "not-found";
}
