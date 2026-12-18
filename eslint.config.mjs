// ESLint runs only the oracle rules here; Biome lints everything else.
import oracles from "@tanstack/eslint-plugin-oracles";
import tsParser from "@typescript-eslint/parser";

const oracleFiles = ["party/oracles/**/*.ts"];
// The production code the oracles own.
const productionFiles = ["party/**/*.ts"];

export default [
  {
    ignores: [
      ...(oracles.configs.recommended.ignores ?? []),
      ".claude/**",
      "e2e/**",
    ],
  },
  {
    files: [...oracleFiles, ...productionFiles],
    languageOptions: { parser: tsParser },
  },
  oracles.configs.recommended,
  {
    files: productionFiles,
    ignores: ["party/**/*.test.ts", ...oracleFiles],
    plugins: { oracle: oracles },
    rules: { "oracle/probe-form": "error" },
  },
];
