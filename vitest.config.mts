import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // Some tests await retry/backoff timers inside Convex actions.
    testTimeout: 30000,
  },
});
