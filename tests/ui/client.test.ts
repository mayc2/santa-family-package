import { describe, expect, it, vi } from "vitest";
import { ApiClient, safeLocalAsset, safeNavigation, takeFragment } from "../../src/ui/shared/client";
import type { BrowserFetch } from "../../src/ui/shared/client";
import { escapeHtml, money, normalizeChildren } from "../../src/ui/shared/display";

describe("browser privacy boundaries", () => {
  it("keeps CSRF in memory and submits it only to same-origin JSON APIs", async () => {
    const calls: { input: RequestInfo | URL; init: RequestInit | undefined }[] = [];
    const fetcher: BrowserFetch = async (input, init) => { calls.push({ input, init }); return Response.json({ ok: true }); };
    const api = new ApiClient(fetcher);
    api.setCsrfToken("synthetic_csrf_token");
    await api.get("/api/session");
    await api.mutate("/api/orders/order_fixture/draft", { expectedVersion: 1, children: [] }, "PATCH");
    expect(calls[0]!.init!.headers).not.toHaveProperty("x-csrf-token");
    expect(calls[1]!.init).toMatchObject({ method: "PATCH", credentials: "same-origin", mode: "same-origin", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
      headers: { "content-type": "application/json", "x-csrf-token": "synthetic_csrf_token" } });
    expect(calls[1]!.input).not.toContain("synthetic_csrf_token");
    api.setCsrfToken(null);
    await api.mutate("/api/auth/otp/request", { email: "adult@example.invalid" });
    expect(calls[2]!.init!.headers).not.toHaveProperty("x-csrf-token");
  });

  it("does not retry an uncertain mutation and never sends to external or traversed paths", async () => {
    const fetcher = vi.fn<BrowserFetch>(async () => { throw new Error("network timeout"); });
    const api = new ApiClient(fetcher);
    await expect(api.mutate("/api/checkout", {})).rejects.toMatchObject({ code: "connection_unconfirmed" });
    expect(fetcher).toHaveBeenCalledTimes(1);
    for (const path of ["https://external.invalid/api", "//external.invalid/api", "/api/../secret", "/api//session"]) {
      await expect(api.get(path)).rejects.toMatchObject({ code: "invalid_route" });
    }
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("removes every fragment before using only a valid invitation in memory", () => {
    const replaceState = vi.fn();
    const token = "synthetic_capability_".padEnd(48, "a");
    expect(takeFragment({ pathname: "/", search: "", hash: `#${token}` }, { replaceState })).toBe(token);
    expect(replaceState).toHaveBeenCalledWith(null, "", "/");
    expect(takeFragment({ pathname: "/helper", search: "", hash: "#<script>" }, { replaceState })).toBeNull();
    expect(replaceState).toHaveBeenLastCalledWith(null, "", "/helper");
  });

  it("accepts only package asset routes and the server checkout host", () => {
    expect(safeLocalAsset("/api/presentation/assets/1/letter_pdf")).toBe("/api/presentation/assets/1/letter_pdf");
    expect(safeLocalAsset("/api/orders/order_fixture/assets/4/audio_mp3")).not.toBeNull();
    for (const path of ["https://external.invalid/letter.pdf", "//external.invalid", "/api/presentation/assets/9/audio_mp3", "/api/presentation/assets/1/letter_pdf?token=secret", "javascript:alert(1)"]) expect(safeLocalAsset(path)).toBeNull();
    expect(safeNavigation("https://checkout.stripe.com/c/pay_fixture", "https://shop.example.invalid", true)).toBe("https://checkout.stripe.com/c/pay_fixture");
    expect(safeNavigation("https://checkout.stripe.com.evil.invalid/", "https://shop.example.invalid", true)).toBeNull();
    expect(safeNavigation("https://checkout.stripe.com/", "https://shop.example.invalid")).toBeNull();
    expect(safeNavigation("javascript:alert(1)", "https://shop.example.invalid", true)).toBeNull();
    expect(safeNavigation("/order?orderId=fixture", "http://localhost:8787")).toBe("/order?orderId=fixture");
  });
});

describe("safe personal detail display", () => {
  it("escapes text and attribute delimiters without treating names as markup", () => {
    expect(escapeHtml('<img src=x onerror="test"> & O\'Neill')).toBe("&lt;img src=x onerror=&quot;test&quot;&gt; &amp; O&#39;Neill");
  });

  it("normalizes bounded optional fields and does not manufacture missing details", () => {
    expect(normalizeChildren([{ displayName: " Zoe\u0308 ", interest: "  ", ageBand: "5_7" }])).toEqual([{ displayName: "Zoë", ageBand: "5_7" }]);
    expect(() => normalizeChildren([{ displayName: "<script>" }])).toThrow();
    expect(() => normalizeChildren([{ displayName: "A".repeat(61) }])).toThrow();
    expect(() => normalizeChildren(Array.from({ length: 5 }, () => ({ displayName: "Fixture" })))).toThrow();
    expect(money(999, "USD")).toBe("$9.99");
    expect(money(-1, "USD")).toBe("Price unavailable");
  });
});
