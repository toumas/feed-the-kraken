import path from "node:path";
import react from "@vitejs/plugin-react";
import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./"),
    },
  },
  test: {
    globals: true,
    environment: "jsdom",
    include: ["**/*.test.tsx", "**/*.test.ts"],
    // Agent worktrees hold full copies of the repository, and Playwright
    // runs the e2e folder. A prototype is a package with tests of its own.
    exclude: [
      ...configDefaults.exclude,
      ".claude/**",
      "e2e/**",
      "prototypes/**",
    ],
    setupFiles: ["./vitest.setup.tsx"],
    coverage: {
      provider: "v8",
      include: ["app/**/*.{ts,tsx}", "party/**/*.ts"],
      exclude: [
        "**/*.test.{ts,tsx}",
        "**/*.d.ts",
        "**/types.ts",
        "app/i18n/**",
      ],
      thresholds: {
        autoUpdate: true,
        lines: 60.49,
        functions: 61.13,
        branches: 56.32,
        statements: 59.29,
      },
    },
  },
});
