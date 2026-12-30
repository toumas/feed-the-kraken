// ESLint runs only the oracle rules here; Biome, at the root of the
// repository, lints everything else.
import oracles from "@tanstack/eslint-plugin-oracles";
import tsParser from "@typescript-eslint/parser";

export default [
  { ignores: ["dist/**"] },
  {
    files: ["oracles/**/*.ts", "src/**/*.{ts,tsx}"],
    languageOptions: { parser: tsParser },
  },
  oracles.configs.recommended,
  oracles.configs.production,
];
