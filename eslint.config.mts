import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";

const compatibleNextVitals = nextVitals.map((config) =>
  "plugins" in config && config.plugins?.["react-hooks"]
    ? {
        ...config,
        rules: {
          ...config.rules,
          "react-hooks/set-state-in-effect": "warn" as const,
        },
      }
    : config,
);

export default defineConfig([
  ...compatibleNextVitals,
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    ".gstack/**",
    ".omx/**",
    "tests/**",
  ]),
]);
