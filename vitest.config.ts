import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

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
          include: ["tests/runtime/**/*.test.ts"],
          setupFiles: ["./tests/runtime/setup.ts"],
          provide: { service: "adult-api" },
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
          include: ["tests/runtime/**/*.test.ts"],
          setupFiles: ["./tests/runtime/setup.ts"],
          provide: { service: "viewer" },
        },
      },
      {
        test: {
          name: "unit",
          environment: "node",
          include: [
            "tests/config/**/*.test.ts",
            "tests/domain/**/*.test.ts",
            "tests/observability/**/*.test.ts",
          ],
        },
      },
    ],
  },
});
