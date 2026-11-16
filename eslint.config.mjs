import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";
const nodeGlobals = {
  __dirname: "readonly", require: "readonly", module: "readonly", exports: "readonly",
  process: "readonly", console: "readonly", Buffer: "readonly", setTimeout: "readonly",
  clearTimeout: "readonly", AbortController: "readonly", TextDecoder: "readonly",
  Request: "readonly", URL: "readonly", URLSearchParams: "readonly",
};

// k6 load-test globals (tests/load/*.js run inside the k6 runtime).
const k6Globals = {
  __ENV: "readonly", __ITER: "readonly", __VU: "readonly",
  http: "readonly", sleep: "readonly", check: "readonly",
  group: "readonly", SharedArray: "readonly", open: "readonly", Options: "readonly",
};

// Browser globals for Playwright scripts that evaluate code inside a real page.
const browserGlobals = {
  window: "readonly", document: "readonly", navigator: "readonly", location: "readonly",
  history: "readonly", localStorage: "readonly", sessionStorage: "readonly",
  alert: "readonly", confirm: "readonly", prompt: "readonly", fetch: "readonly",
  setTimeout: "readonly", setInterval: "readonly", clearTimeout: "readonly",
  clearInterval: "readonly", requestAnimationFrame: "readonly",
  cancelAnimationFrame: "readonly", performance: "readonly",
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
    "@typescript-eslint/no-unused-vars": ["warn", {
      argsIgnorePattern: "^_",
      varsIgnorePattern: "^_",
      caughtErrorsIgnorePattern: "^_",
    }],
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
  files: ["tests/load/**/*.js"],
  languageOptions: { globals: k6Globals },
}, {
  files: ["scripts/browser-agent-ui/**"],
  languageOptions: { globals: { ...nodeGlobals, ...browserGlobals } },
}, {
  ignores: ["node_modules/**", ".next/**", "out/**", "build/**", "next-env.d.ts", "examples/**", "skills"]
}];

export default eslintConfig;
