import { exports } from "cloudflare:workers";
import { beforeAll, describe, expect, inject, it } from "vitest";

declare module "vitest" {
  export interface ProvidedContext {
    service: "adult-api" | "viewer";
  }
}

function expectPrivateResponse(response: Response): void {
  expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
  expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  expect(response.headers.get("x-robots-tag")).toContain("noindex");
  expect(response.headers.has("set-cookie")).toBe(false);
  expect(response.headers.has("access-control-allow-origin")).toBe(false);
  expect(response.headers.has("access-control-allow-credentials")).toBe(false);
}

describe("Worker public boundary", () => {
  beforeAll(async () => {
    // The test binding lazily compiles/loads the complete application on first
    // dispatch. Keep that one-time test harness startup out of request budgets.
    expect((await exports.default.fetch("https://fixture.invalid/health")).status).toBe(200);
  }, 20_000);
  it("serves health from the configured Worker without creating a session", async () => {
    const response = await exports.default.fetch("https://fixture.invalid/health");

    expect(response.status).toBe(200);
    expectPrivateResponse(response);
    expect(await response.json()).toEqual({ status: "ok", service: inject("service") });
  });

  it("supports a body-free HEAD health check", async () => {
    const response = await exports.default.fetch("https://fixture.invalid/health", { method: "HEAD" });

    expect(response.status).toBe(200);
    expectPrivateResponse(response);
    expect(await response.text()).toBe("");
  });

  it("returns a private generic 404 without reflecting request content", async () => {
    const sentinel = "synthetic-private-value";
    const response = await exports.default.fetch(
      `https://fixture.invalid/missing/${sentinel}?otp=${sentinel}`,
      { headers: { authorization: `Bearer ${sentinel}`, cookie: `session=${sentinel}` } },
    );

    expect(response.status).toBe(404);
    expectPrivateResponse(response);
    expect(await response.json()).toEqual({ error: "not_found" });
    expect([...response.headers.values()].join(" ")).not.toContain(sentinel);
  });

  it("returns a body-free 404 for HEAD on an unknown route", async () => {
    const response = await exports.default.fetch("https://fixture.invalid/missing", { method: "HEAD" });

    expect(response.status).toBe(404);
    expectPrivateResponse(response);
    expect(await response.text()).toBe("");
  });

  it.each(["POST", "PUT", "PATCH", "DELETE", "OPTIONS"])(
    "does not turn %s health requests into a live application command",
    async (method) => {
      const response = await exports.default.fetch("https://fixture.invalid/health", { method });

      expect(response.status).toBe(404);
      expectPrivateResponse(response);
      expect(await response.json()).toEqual({ error: "not_found" });
    },
  );

  it.each([
    ["POST", "/checkout"],
    ["POST", "/webhooks/stripe"],
    ["POST", "/orders/synthetic-order/submit"],
    ["POST", "/orders/synthetic-order/help"],
    ["POST", "/presentation/redeem"],
    ["GET", "/presentation/assets/synthetic-file"],
    ["GET", "/orders/synthetic-order"],
  ])("keeps the unprefixed %s %s route unavailable", async (method, path) => {
    const response = await exports.default.fetch(`https://fixture.invalid${path}`, { method });

    expect(response.status).toBe(404);
    expectPrivateResponse(response);
    expect(await response.json()).toEqual({ error: "not_found" });
  });
});
