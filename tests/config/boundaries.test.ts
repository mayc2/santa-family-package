import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import { describe, expect, it } from "vitest";

const configurations = [
  { filename: "wrangler.jsonc", entrypoint: "src/worker-api/index.ts" },
  { filename: "wrangler.viewer.jsonc", entrypoint: "src/viewer-worker/index.ts" },
];

function readConfiguration(filename: string): Record<string, unknown> {
  const path = fileURLToPath(new URL(`../../${filename}`, import.meta.url));
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
}

describe.each(configurations)("$filename foundation isolation", ({ filename, entrypoint }) => {
  it("uses its own entrypoint with explicit runtime compatibility", () => {
    const config = readConfiguration(filename);

    expect(config.main).toBe(entrypoint);
    expect(config.compatibility_date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(config.compatibility_flags).toContain("nodejs_compat");
  });

  it("does not enable a public Worker URL or route", () => {
    const config = readConfiguration(filename);

    expect(config.workers_dev).toBe(false);
    expect(config.preview_urls).toBe(false);
    expect(config.route).toBeUndefined();
    expect(config.routes ?? []).toEqual([]);
    expect(config.account_id).toBeUndefined();
    expect(config.zone_id).toBeUndefined();
    expect(config.env).toBeUndefined();
  });

  it("has no live storage, provider, scheduler, or cross-Worker bindings", () => {
    const config = readConfiguration(filename);
    const resourceKeys = [
      "d1_databases", "r2_buckets", "kv_namespaces", "services", "queues", "workflows",
      "durable_objects", "hyperdrive", "ai", "vectorize", "browser", "triggers",
    ];

    for (const key of resourceKeys) expect(config[key], key).toBeUndefined();
    expect(config.vars ?? {}).toEqual({});
  });

  it("enables explicit logs and traces while excluding invocation logs", () => {
    const config = readConfiguration(filename);

    expect(config.observability).toMatchObject({
      enabled: true,
      redact_query_string: true,
      logs: { enabled: true, invocation_logs: false },
      traces: { enabled: true },
    });
  });
});

it("keeps adult and viewer deployment identities distinct", () => {
  const adult = readConfiguration("wrangler.jsonc");
  const viewer = readConfiguration("wrangler.viewer.jsonc");

  expect(adult.name).not.toBe(viewer.name);
  expect(adult.main).not.toBe(viewer.main);
});
