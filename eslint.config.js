import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["**/dist/**", "**/node_modules/**", "plugin/bin/miraviz.mjs", "coverage/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
);
