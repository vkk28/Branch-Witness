import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: [
      "packages/**/*.test.ts",
      "apps/**/*.test.ts",
      "templates/**/*.test.ts",
    ],
    testTimeout: 120_000,
    hookTimeout: 30_000,
    pool: "forks",
  },
});
