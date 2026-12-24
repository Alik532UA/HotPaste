import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import svelte from "eslint-plugin-svelte";
import { defineConfig } from "eslint/config";
import globals from "globals";
import ts from "typescript-eslint";

/** Лише `src`: помилки в коді, а не стиль — стилем опікується Prettier. */
export default defineConfig(
  { ignores: ["dist/", "node_modules/", "src-tauri/", "test-results/"] },
  js.configs.recommended,
  ts.configs.recommended,
  svelte.configs.recommended,
  prettier,
  svelte.configs.prettier,
  {
    languageOptions: { globals: { ...globals.browser, ...globals.node } },
    // Невідомі імена ловить TypeScript, і точніше.
    rules: { "no-undef": "off" },
  },
  {
    files: ["**/*.svelte", "**/*.svelte.ts"],
    languageOptions: {
      parserOptions: { parser: ts.parser, extraFileExtensions: [".svelte"] },
    },
  },
  {
    rules: {
      // Вимкнено, щоб не тонути в шумі: наявні {@html} уже йдуть через
      // sanitize*, Date і URL живуть у межах виклику, а списки без ключів
      // (меню, палітри) власного стану не мають.
      "svelte/require-each-key": "off",
      "svelte/no-at-html-tags": "off",
      "svelte/prefer-svelte-reactivity": "off",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrors: "none",
          enableAutofixRemoval: { imports: true },
        },
      ],
    },
  },
);
