import nextCoreWebVitals from "eslint-config-next/core-web-vitals";
import nextTypescript from "eslint-config-next/typescript";
const nodeGlobals = {
  __dirname: "readonly", require: "readonly", module: "readonly", exports: "readonly",
  process: "readonly", console: "readonly", Buffer: "readonly", setTimeout: "readonly",
  clearTimeout: "readonly", AbortController: "readonly", TextDecoder: "readonly",
  Request: "readonly", URL: "readonly", URLSearchParams: "readonly",
  // Node 18+ exposes global fetch; the e2e browser scripts use it.
  fetch: "readonly",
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
  // Loading data in an effect and storing it in state is this app's established pattern (69 sites); the rule is advisory here.
  files: ["src/**/*.{ts,tsx}"],
  rules: { "react-hooks/set-state-in-effect": "warn" },
}, {
  // Layering guardrails (enforced architecture, not aspiration): these rules
  // codify the boundaries that already hold across the codebase.
  //
  //   app (routes/pages)          composition root — may import everything below
  //   services                    domain logic — must stay framework-free:
  //                               never import app routes or UI components
  //   lib                         shared primitives — may not reach into
  //                               services (except the frozen legacy set
  //                               below) or UI components
  //   components / hooks          UI layer — never import app routes
  //
  // To add a deliberate exception, prefer refactoring the import direction;
  // if a legacy file genuinely must stay, extend the exact allowlist below
  // with a dated comment in the PR description.
  files: ["src/services/**/*.ts", "src/lib/**/*.ts"],
  rules: {
    "no-restricted-imports": ["error", {
      patterns: [
        {
          group: ["@/app/**", "@/components/**"],
          message: "services/lib must not depend on app routes or UI components: invert the dependency (move shared logic into lib/services and have app import it).",
        },
        {
          group: ["@/app/**", "@/app/*"],
          message: "services/lib must not import route handlers; extract shared logic into services or lib and import from there.",
        },
      ],
    }],
  },
}, {
  // UI and worker layers must never import route handlers.
  files: ["src/components/**/*.{ts,tsx}", "src/hooks/**/*.ts"],
  rules: {
    "no-restricted-imports": ["error", {
      patterns: [
        {
          group: ["@/app/**", "@/app/*"],
          message: "components/hooks must not import app routes; call APIs via fetch or move shared logic into lib/services.",
        },
      ],
    }],
  },
}, {
  // lib must not import services — with a frozen legacy allowlist. These four
  // files predate the boundary; they may keep their existing imports but must
  // not gain new ones. Do NOT extend this list without an explicit decision.
  files: ["src/lib/**/*.ts"],
  rules: {
    "no-restricted-imports": ["error", {
      patterns: [
        {
          group: ["@/services/**", "@/services/*"],
          message: "lib must not depend on services: move the needed primitive into lib, or move the consuming code into services/app.",
        },
      ],
    }],
  },
}, {
  // Frozen legacy exceptions to the lib -> services boundary (see above).
  files: [
    "src/lib/api-handler.ts",
    "src/lib/workflow-doctor.ts",
    "src/lib/canvas-cost.ts",
    "src/lib/agent-tool-policy-form.ts",
  ],
  rules: {
    "no-restricted-imports": "off",
  },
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
