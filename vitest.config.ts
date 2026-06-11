import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "tests/**/*.test.ts"],
    setupFiles: ["tests/setup.ts"],
    testTimeout: 20_000,
    coverage: {
      provider: "v8",
      // the OpenTUI view (App.tsx) and process entry (index.tsx) are exercised
      // by the ConPTY e2e suite, not unit tests
      include: ["src/lib/**/*.ts", "src/tui/tree.ts"],
      exclude: ["src/**/*.test.ts"],
      reporter: ["text", "html", "lcov", "json-summary"],
      thresholds: {
        lines: 100,
        statements: 100,
        branches: 100,
        functions: 100,
      },
    },
  },
});
