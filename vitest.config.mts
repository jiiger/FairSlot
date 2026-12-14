import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "./src"),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "tests/**/*.test.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "html", "json-summary"],
      include: ["src/domain/**/*.ts"],
      exclude: [
        "src/domain/**/*.test.ts",
        "src/domain/**/__tests__/**",
        "src/domain/clock.ts",
        "src/domain/events.ts",
        "src/domain/**/types.ts",
        "src/domain/**/*.d.ts",
      ],
      thresholds: {
        statements: 95,
        branches: 95,
        functions: 95,
        lines: 95,
      },
    },
  },
});
