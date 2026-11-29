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

  it("permits only the declared local storage boundary", () => {
    const config = readConfiguration(filename);
    const resourceKeys = [
      "kv_namespaces", "queues",
      "durable_objects", "hyperdrive", "ai", "vectorize", "browser",
    ];

    for (const key of resourceKeys) expect(config[key], key).toBeUndefined();
    if (filename === "wrangler.jsonc") {
      expect(config.assets).toEqual({ directory: "./dist/adult", binding: "ASSETS", run_worker_first: true });
      expect(config.triggers).toEqual({ crons: ["* * * * *"] });
      expect(config.services).toBeUndefined();
      expect(config.workflows).toEqual([{ name: "santa-family-fulfillment-local", binding: "FULFILLMENT", class_name: "FamilyFulfillment" }]);
      expect(config.d1_databases).toEqual([{ binding: "ORDER_DB", database_name: "santa-orders-local", database_id: "00000000-0000-0000-0000-000000000001", migrations_dir: "migrations", remote: false }]);
      expect(config.r2_buckets).toEqual([{ binding: "PACKAGE_ASSETS", bucket_name: "santa-package-assets-local", remote: false }]);
      expect(config.vars).toEqual({ APP_MODE: "synthetic", ADULT_ORIGIN: "http://localhost:8787", VIEWER_ORIGIN: "http://localhost:8788" });
    } else {
      expect(config.assets).toEqual({ directory: "./dist/viewer", binding: "ASSETS", run_worker_first: true });
      expect(config.triggers).toBeUndefined();
      expect(config.services).toEqual([{ binding: "PRESENTATION", service: "santa-family-package-adult-local", entrypoint: "PresentationGateway" }]);
      expect(config.workflows).toBeUndefined();
      expect(config.d1_databases).toBeUndefined();
      expect(config.r2_buckets).toBeUndefined();
      expect(config.vars ?? {}).toEqual({});
    }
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
