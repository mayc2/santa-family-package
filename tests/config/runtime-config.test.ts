import { describe, expect, it } from "vitest";
import { loadRuntimeConfiguration } from "../../src/runtime-config";
import { readBoundedBody, readJsonObject, sessionCookie, cookieValue, requireOrigin } from "../../src/worker-api/http";

const local = { APP_MODE: "synthetic", ADULT_ORIGIN: "http://localhost:8787", VIEWER_ORIGIN: "http://localhost:8788" };
const privateConfigFixture = "0123456789abcdef".repeat(4);

describe("deployment gates", () => {
  it("isolates synthetic mode from real provider calls", () => {
    expect(loadRuntimeConfiguration({ ...local, STRIPE_SECRET_KEY: "synthetic-sentinel" })).toMatchObject({ mode: "synthetic", salesEnabled: true, providersApproved: false });
  });
  it("does not accept a public hostname for implicit synthetic processing", () => {
    expect(() => loadRuntimeConfiguration({ ...local, ADULT_ORIGIN: "https://public.example.com" })).toThrow("synthetic_origin_required");
  });
  it("blocks live selling when any release decision is missing", () => {
    const config = loadRuntimeConfiguration({ APP_MODE: "production", ADULT_ORIGIN: "https://adult.example.invalid", VIEWER_ORIGIN: "https://viewer.example.invalid", IDENTITY_PEPPER: privateConfigFixture, LIVE_SALES_ENABLED: "true" });
    expect(config.salesEnabled).toBe(false);
    expect(config.childDataApproved).toBe(false);
    expect(config.providersApproved).toBe(false);
  });
  it("requires an independent production secret and HTTPS origins", () => {
    expect(() => loadRuntimeConfiguration({ ...local, APP_MODE: "production" })).toThrow("https_required");
    expect(() => loadRuntimeConfiguration({ APP_MODE: "production", ADULT_ORIGIN: "https://adult.example.invalid", VIEWER_ORIGIN: "https://viewer.example.invalid" })).toThrow("identity_secret_missing");
  });
  it("keeps production sales closed even when providers are approved", () => {
    const config = loadRuntimeConfiguration({ APP_MODE: "production", ADULT_ORIGIN: "https://adult.example.invalid", VIEWER_ORIGIN: "https://viewer.example.invalid", IDENTITY_PEPPER: privateConfigFixture, RELEASE_GATES: JSON.stringify({ providers: true, childData: true }) });
    expect(config.providersApproved).toBe(true);
    expect(config.salesEnabled).toBe(false);
  });
});

describe("HTTP boundaries", () => {
  it("bounds streamed request bytes even without Content-Length", async () => {
    const request = new Request("https://adult.example.invalid", { method: "POST", body: "x".repeat(101) });
    await expect(readBoundedBody(request, 100)).rejects.toMatchObject({ status: 413 });
  });
  it("rejects JSON arrays and content types that bypass browser preflight", async () => {
    await expect(readJsonObject(new Request("https://adult.example.invalid", { method: "POST", headers: { "Content-Type": "text/plain" }, body: "{}" }))).rejects.toMatchObject({ status: 415 });
    await expect(readJsonObject(new Request("https://adult.example.invalid", { method: "POST", headers: { "Content-Type": "application/json" }, body: "[]" }))).rejects.toMatchObject({ status: 400 });
  });
  it("requires exact Origin including port", () => {
    expect(() => requireOrigin(new Request("https://adult.example.invalid", { headers: { Origin: "https://adult.example.invalid.evil.invalid" } }), "https://adult.example.invalid")).toThrow("origin_denied");
  });
  it("uses host-only HttpOnly cookies and rejects ambiguous duplicate cookies", () => {
    const cookie = sessionCookie("adult", "a".repeat(43), 3600, true);
    expect(cookie).toContain("__Host-santa_adult=");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).not.toContain("Domain=");
    expect(cookieValue(new Request("https://adult.example.invalid", { headers: { Cookie: `test=${"a".repeat(32)}; test=${"b".repeat(32)}` } }), "test")).toBeUndefined();
  });
});
