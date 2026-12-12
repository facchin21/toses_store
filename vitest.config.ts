import { defineConfig } from "vitest/config";

const TEST_DB = process.env.TEST_DATABASE_URL ?? "postgresql://neondb_owner:ownerpass@localhost:55432/toses_test";

export default defineConfig({
  test: {
    globalSetup: ["./tests/global-setup.ts"],
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    env: {
      NODE_ENV: "test",
      APP_BASE_URL: "http://localhost:3000",
      BETTER_AUTH_URL: "http://localhost:3000",
      BETTER_AUTH_SECRET: "test-secret-0123456789-0123456789-abcdef",
      DATABASE_URL: TEST_DB,
      TEST_DATABASE_URL: TEST_DB,
      MP_ACCESS_TOKEN: "TEST-not-a-real-token",
      MP_WEBHOOK_SECRET: "test-webhook-secret-123456",
    },
  },
});
