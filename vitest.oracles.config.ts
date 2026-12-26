import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config";

// One oracle, or one of its laws, for scripts/oracle-gaps.mjs.
const { GAPS_ORACLE, GAPS_LAW } = process.env;
const config = mergeConfig(
  base,
  defineConfig({
    test: GAPS_LAW ? { testNamePattern: new RegExp(`^${GAPS_LAW} `) } : {},
  }),
);
if (GAPS_ORACLE && config.test) config.test.include = [GAPS_ORACLE];
export default config;
