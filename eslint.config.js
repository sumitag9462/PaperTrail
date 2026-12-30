import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "dist/**",
      "node_modules/**",
      "prisma/migrations/**",
      "tests-output/**",
      "coverage/**",
      "playwright-report/**",
      "test-results/**",
      "qa-audit/**",
      "qa-remediation/**",
      "scripts/generate.cjs"
    ]
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_"
        }
      ],
      "@typescript-eslint/no-explicit-any": "warn"
    }
  },
  {
    files: ["shared/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "node:*",
                "@prisma/*",
                "../server/*",
                "../src/*",
                "express",
                "react*"
              ],
              message:
                "shared/ must stay pure (no Node, Prisma, Express, or DOM imports)."
            }
          ]
        }
      ]
    }
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["node:*", "@prisma/*", "../server/*", "express"],
              message:
                "src/ must never import server modules, Prisma, Express, or Node APIs."
            }
          ]
        }
      ]
    }
  }
);
