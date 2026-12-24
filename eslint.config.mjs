import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // A call that gets no answer would replace the page with the error page and lose what was typed.
    files: ["src/components/**/*.tsx", "src/components/**/*.ts", "src/app/**/*.tsx"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...[
          "AwaitExpression > CallExpression[callee.name=/^(?!callAction$).+Action$/]",
          "MemberExpression[property.name=/^(then|finally)$/] > CallExpression[callee.name=/^(?!callAction$).+Action$/]",
          "CallExpression[callee.name='useActionState'] > Identifier[name=/Action$/]",
        ].map((selector) => ({
          selector,
          message: "Call server actions through callAction, useSaveOnce (when it adds something) or formAction, so a lost connection keeps the form open.",
        })),
      ],
    },
  },
  globalIgnores([".next/**", "out/**", "build/**", "dist/**", "drizzle/**", "public/sw.js", "public/ocr-assets/**", "next-env.d.ts"]),
]);

export default eslintConfig;
