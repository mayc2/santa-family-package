import { afterEach, beforeEach, expect, vi } from "vitest";

const outboundFetch = vi.fn<typeof fetch>(async () => {
  throw new Error("Unexpected outbound HTTP request in a runtime fixture");
});

beforeEach(() => {
  outboundFetch.mockClear();
  vi.stubGlobal("fetch", outboundFetch);
});

afterEach(() => {
  try {
    expect(outboundFetch, "Runtime fixtures must not contact external services").not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
