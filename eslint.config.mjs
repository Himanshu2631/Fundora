import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";

const eslintConfig = defineConfig([
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    ".venv/**",
    "ml/**",
    "scratch/**",
  ]),
  ...nextVitals,
  // Disable React Compiler plugin rules that produce false positives for
  // valid, standard React patterns (async fetchers in useEffect, initialization
  // setState, Date.now() in memoized fallbacks). These are lint-only warnings
  // and do not affect runtime behaviour.
  {
    rules: {
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/purity": "off",
      "react-hooks/preserve-manual-memoization": "off",
      "react/no-unescaped-entities": "off",
    },
  },
]);

export default eslintConfig;
