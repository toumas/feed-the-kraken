import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";
import { defineConfig } from "vitest/config";

// The build is one HTML file, so the prototype can be shared as a page.
export default defineConfig({
  plugins: [react(), viteSingleFile()],
  test: { include: ["src/**/*.test.ts", "oracles/**/*.oracle.test.ts"] },
});
