import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";
const nodeGlobals = {
  __dirname: "readonly", require: "readonly", module: "readonly", exports: "readonly",
  process: "readonly", console: "readonly", Buffer: "readonly", setTimeout: "readonly",
  clearTimeout: "readonly", AbortController: "readonly", TextDecoder: "readonly",
  Request: "readonly", URL: "readonly", URLSearchParams: "readonly",
};

const eslintConfig = [...nextCoreWebVitals, ...nextTypescript, {
  rules: {
    // TypeScript rules
    "@typescript-eslint/no-explicit-any": "off",
    "@typescript-eslint/no-non-null-assertion": "off",
    "@typescript-eslint/ban-ts-comment": "off",
    "@typescript-eslint/prefer-as-const": "off",
    "@typescript-eslint/no-unused-disable-directive": "off",
    
    // React rules
    "react-hooks/exhaustive-deps": "off",
    "react-hooks/purity": "off",
    "react/no-unescaped-entities": "off",
    "react/display-name": "off",
    "react/prop-types": "off",
    "react-compiler/react-compiler": "off",
    
    // Next.js rules
    "@next/next/no-img-element": "off",
    "@next/next/no-html-link-for-pages": "off",
    
    // General JavaScript rules
    "no-unused-vars": "off",
    "no-console": "off",
    "no-debugger": "error",
    "no-undef": "error",
    "no-empty": "off",
    "no-irregular-whitespace": "off",
    "no-case-declarations": "off",
    "no-fallthrough": "off",
    "no-mixed-spaces-and-tabs": "off",
    "no-useless-escape": "off",
  },
}, {
  files: ["**/*.{ts,tsx}"],
  rules: { "no-undef": "off" },
}, {
  files: ["**/*.cjs"],
  languageOptions: { sourceType: "commonjs", globals: nodeGlobals },
  rules: { "@typescript-eslint/no-require-imports": "off" },
}, {
  files: ["scripts/**/*.{js,mjs}"],
  languageOptions: { globals: nodeGlobals },
}, {
  ignores: ["node_modules/**", ".next/**", "out/**", "build/**", "next-env.d.ts", "examples/**", "skills"]
}];

export default eslintConfig;
