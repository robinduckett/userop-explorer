import js from "@eslint/js";
import tseslint from "typescript-eslint";
import jsdoc from "eslint-plugin-jsdoc";

export default tseslint.config(
  { ignores: ["node_modules", "coverage", "dist", "scripts/relay-samples", "scripts/wild-samples"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  jsdoc.configs["flat/recommended-typescript"],
  {
    files: ["**/*.ts", "**/*.tsx"],
    rules: {
      // every function carries a doc comment with a real description;
      // TypeScript owns the types, so @param/@returns tags stay optional
      "jsdoc/require-jsdoc": [
        "error",
        {
          require: {
            FunctionDeclaration: true,
            MethodDefinition: true,
            ClassDeclaration: true,
            ArrowFunctionExpression: false,
            FunctionExpression: false,
          },
          contexts: [
            "ExportNamedDeclaration > VariableDeclaration > VariableDeclarator > ArrowFunctionExpression",
            "ExportDefaultDeclaration > ArrowFunctionExpression",
          ],
          checkConstructors: false,
        },
      ],
      "jsdoc/require-description": ["error", { contexts: ["any"] }],
      "jsdoc/require-param": "off",
      "jsdoc/require-returns": "off",
      "jsdoc/require-yields": "off",
      "jsdoc/check-tag-names": ["error", { definedTags: ["remarks"] }],

      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "no-empty": ["error", { allowEmptyCatch: true }],
    },
  },
  {
    // test files exercise internals — doc comments there are noise
    files: ["**/*.test.ts", "**/*.test.tsx", "tests/**"],
    rules: {
      "jsdoc/require-jsdoc": "off",
      "jsdoc/require-description": "off",
    },
  },
  {
    // dev scripts: keep the doc requirement for functions but stay loose otherwise
    files: ["scripts/**"],
    rules: {
      "@typescript-eslint/no-unused-vars": "off",
    },
  },
);
