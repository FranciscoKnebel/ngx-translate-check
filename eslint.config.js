import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

export default defineConfig(
  {
    files: ["test/**/*.js", "scripts/**/*.js"],
    extends: [js.configs.recommended],
    languageOptions: {
      globals: { process: "readonly", URL: "readonly" },
    },
  },
  {
    files: ["src/**/*.ts"],
    extends: [js.configs.recommended, tseslint.configs.recommended],
  },
);
