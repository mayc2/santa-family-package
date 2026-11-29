import { describe, expect, it, vi } from "vitest";
import { createEmailProvider } from "../../src/providers/resend";
import type { ProviderFetch } from "../../src/providers/http";

const configuration = {
  APP_MODE: "staging", ADULT_ORIGIN: "https://adult.example.invalid",
  EMAIL_APPROVAL_VERSION: "synthetic-contract-v1", EMAIL_TRACKING_DISABLED: "true",
  RESEND_API_KEY: "re_synthetic_test_key", EMAIL_FROM: "accounts@example.invalid",
  EMAIL_COST_UPPER_BOUND_MICROS: "900",
};
const command = { recipientId: "challenge_fixture", idempotencyKey: "otp:challenge_fixture", purpose: "otp" as const, otpCode: "123456" };

describe("transactional email contract", () => {
  it("uses the server mailbox resolver and sends one plain text OTP with the provider idempotency key", async () => {
    let request: Request | undefined;
    const fetcher = vi.fn<ProviderFetch>(async (input, init) => {
      request = new Request(input, init);
      return Response.json({ id: "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794" });
    });
    const resolve = vi.fn(async () => "purchaser@example.invalid");
    const provider = createEmailProvider(configuration, resolve, fetcher);
    expect(fetcher).not.toHaveBeenCalled();
    const result = await provider.send(command);
    expect(result).toMatchObject({ status: "accepted", usage: { costUsdMicros: 900, certainty: "upper_bound" } });
    expect(JSON.stringify(result)).not.toMatch(/123456|purchaser@example/);
    expect(resolve).toHaveBeenCalledWith("challenge_fixture");
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(request!.url).toBe("https://api.resend.com/emails");
    expect(request!.redirect).toBe("error");
    expect(request!.headers.get("idempotency-key")).toBe(command.idempotencyKey);
    const body = await request!.json() as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(["from", "subject", "tags", "text", "to"]);
    expect(body.to).toEqual(["purchaser@example.invalid"]);
    expect(body.text).toContain("123456");
  });

  it("fails closed for unapproved configuration and unknown recipients without any request", async () => {
    const fetcher = vi.fn<ProviderFetch>();
    for (const patch of [{ EMAIL_APPROVAL_VERSION: "" }, { EMAIL_TRACKING_DISABLED: "false" }, { EMAIL_COST_UPPER_BOUND_MICROS: "0" }, { APP_MODE: "synthetic" }]) {
      expect(await createEmailProvider({ ...configuration, ...patch }, async () => "p@example.invalid", fetcher).send(command))
        .toMatchObject({ status: "failed", code: "not_configured" });
    }
    expect(await createEmailProvider(configuration, async () => null, fetcher).send(command)).toMatchObject({ status: "failed", code: "invalid_request" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("does not retry unknown acceptance or leak upstream errors", async () => {
    const fetcher = vi.fn<ProviderFetch>(async () => { throw new Error("private-provider-error"); });
    const provider = createEmailProvider(configuration, async () => "p@example.invalid", fetcher);
    expect(await provider.send(command)).toEqual({ status: "unknown", code: "timeout", reconcileRequired: true,
      usage: { units: 1, unit: "request", costUsdMicros: 900, certainty: "upper_bound" } });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("keeps retention notices neutral and rejects OTPs on other templates", async () => {
    let text = "";
    const fetcher: ProviderFetch = async (input, init) => {
      text = String((await new Request(input, init).json() as { text: string }).text);
      return Response.json({ id: "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794" });
    };
    const provider = createEmailProvider(configuration, async () => "p@example.invalid", fetcher);
    expect(await provider.send({ ...command, purpose: "retention_notice" })).toMatchObject({ status: "failed", code: "invalid_request" });
    expect(await provider.send({ recipientId: command.recipientId, idempotencyKey: "notice:fixture", purpose: "retention_notice" })).toMatchObject({ status: "accepted" });
    expect(text).toContain("paid entitlement remains resumable");
    expect(text).toContain("https://adult.example.invalid/account");
    expect(text).not.toMatch(/token|123456|refund automatically/);
  });

  it("anchors the access-expiry notice to the original window without adding private links", async () => {
    let text = "";
    const fetcher: ProviderFetch = async (input, init) => {
      text = (await new Request(input, init).json() as { text: string }).text;
      return Response.json({ id: "49a3999c-0ce1-4ea6-ab68-afcd6dc2e794" });
    };
    const result = await createEmailProvider(configuration, async () => "p@example.invalid", fetcher)
      .send({ recipientId: "buyer_fixture", idempotencyKey: "expiry:order_fixture", purpose: "access_expiry" });
    expect(result.status).toBe("accepted");
    expect(text).toContain("original access expiry date");
    expect(text).toContain("do not extend the original access window");
    expect(text).toContain("https://adult.example.invalid/account");
    expect(text).not.toMatch(/#|token|child|123456/);
  });
});
