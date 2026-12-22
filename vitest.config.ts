import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": import.meta.dirname } },
  test: { env: { PGLITE_DIR: "memory://", DATABASE_URL: process.env.TEST_DATABASE_URL ?? "", LLM_API_KEY: "" }, testTimeout: 20_000, hookTimeout: 40_000 },
});
