import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const migrations = await readD1Migrations("./migrations");

export default defineConfig({
  test: {
    projects: [
      {
        plugins: [
          cloudflareTest({
            wrangler: { configPath: "./wrangler.jsonc" },
          }),
        ],
        test: {
          name: "adult-runtime",
          // Bound cold-start and Web Crypto fan-out on small local/CI runners.
          maxWorkers: 4,
          include: [
            "tests/runtime/**/*.test.ts",
            "tests/storage/**/*.test.ts",
            "tests/identity/**/*.test.ts",
            "tests/fulfillment/**/*.test.ts",
            "tests/integration/**/*.test.ts",
            "tests/operations/**/*.test.ts",
            "tests/rendering/**/*.workers.test.ts"
          ],
          setupFiles: ["./tests/runtime/setup.ts"],
          provide: { service: "adult-api", migrations },
        },
      },
      {
        plugins: [
          cloudflareTest({
            wrangler: { configPath: "./wrangler.viewer.jsonc" },
          }),
        ],
        test: {
          name: "viewer-runtime",
          maxWorkers: 1,
          include: ["tests/runtime/**/*.test.ts"],
          setupFiles: ["./tests/runtime/setup.ts"],
          provide: { service: "viewer" },
        },
      },
      {
        test: {
          name: "unit",
          maxWorkers: 4,
          environment: "node",
          include: [
            "tests/config/**/*.test.ts",
            "tests/domain/**/*.test.ts",
            "tests/observability/**/*.test.ts",
            "tests/providers/**/*.test.ts",
            "tests/rendering/**/*.test.ts",
            "tests/ui/**/*.test.ts",
          ],
          exclude: ["**/*.workers.test.ts"],
        },
      },
    ],
  },
});
