import css from "@eslint/css";
import js from "@eslint/js";
import html from "@html-eslint/eslint-plugin";
import htmlParser from "@html-eslint/parser";
import globals from "globals";

// Runtime modules can depend on one another, but must be usable without
// starting the gateway or copying the build and test tools onto the bridge.
const runtimeBoundary = ["error", {
  patterns: ["**/manager.cjs", "**/ci/**", "**/tests/**", "**/dev/**"],
}];

export default [
  {
    files: ["**/*.{js,cjs,mjs}"],
    rules: {
      ...js.configs.recommended.rules,
      "no-unused-vars": ["error", { caughtErrors: "none", argsIgnorePattern: "^_" }],
      "no-empty": ["error", { allowEmptyCatch: true }],
      "no-promise-executor-return": "error",
      "no-return-assign": "error",
      "no-self-compare": "error",
      "no-unreachable-loop": "error",
      "prefer-const": "error",
    },
  },
  {
    files: ["**/*.{cjs,mjs}"],
    languageOptions: { globals: globals.node },
  },
  {
    files: ["linux/**/*.{cjs,mjs}"],
    rules: {
      "no-restricted-modules": runtimeBoundary,
      "no-restricted-imports": runtimeBoundary,
      // Input validation and log redaction deliberately match ASCII control bytes.
      "no-control-regex": "off",
    },
  },
  {
    files: ["linux/**/*.js"],
    languageOptions: { sourceType: "script", globals: { ...globals.browser, tr: "readonly" } },
  },
  {
    files: ["linux/language.js"],
    languageOptions: { globals: { module: "readonly" } },
  },
  {
    files: ["tests/test_enrollment.cjs"],
    languageOptions: { globals: { document: "readonly", innerWidth: "readonly", getComputedStyle: "readonly" } },
  },
  {
    files: ["**/*.css"],
    plugins: { css },
    language: "css/css",
    rules: {
      ...css.configs.recommended.rules,
      // The three stylesheets share theme variables declared in dashboard.css.
      "css/no-invalid-properties": ["error", { allowUnknownVariables: true }],
      "css/use-baseline": "off",
    },
  },
  {
    files: ["**/*.html"],
    plugins: { html },
    languageOptions: { parser: htmlParser },
    rules: {
      "html/require-doctype": "error",
      "html/require-lang": "error",
      "html/require-title": "error",
      "html/require-img-alt": "error",
      "html/no-duplicate-id": "error",
      "html/no-duplicate-attrs": "error",
      "html/no-nested-interactive": "error",
      "html/no-positive-tabindex": "error",
      "html/require-closing-tags": "error",
    },
  },
  {
    files: ["linux/index.html"],
    rules: {
      "html/require-attrs": ["error", { tag: "script", attr: "src", message: "Load dashboard scripts from modules." }],
      "html/no-restricted-tags": ["error", { tagPatterns: ["^style$"], message: "Use the shared stylesheets." }],
      "html/no-restricted-attrs": ["error", {
        tagPatterns: [".*"], attrPatterns: ["^on[a-z]+"], message: "Bind events in the owning module.",
      }],
    },
  },
];
