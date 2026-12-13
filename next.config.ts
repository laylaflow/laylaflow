import type { NextConfig } from 'next'

const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
  { key: 'Cross-Origin-Resource-Policy', value: 'same-origin' },
  // Start in report-only mode: collect compatibility signals before enforcing
  // a nonce-based CSP across Next.js and third-party integration surfaces.
  { key: 'Content-Security-Policy-Report-Only', value: "default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'" },
  ...(process.env.NODE_ENV === 'production'
    ? [{ key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' }]
    : []),
]

const nextConfig: NextConfig = {
  output: 'standalone',
  reactStrictMode: true,
  poweredByHeader: false,
  // The QuickJS WASM sandbox ships CJS glue with embedded base64 that Turbopack
  // cannot re-parse as ESM chunks; require it at runtime from node_modules
  // (single-file variant, so no extra .wasm asset needs tracing).
  // unpdf carries a full pdf.js build that is only needed when a PDF is uploaded; it is loaded at runtime, not bundled.
  serverExternalPackages: ['quickjs-emscripten-core', '@jitl/quickjs-singlefile-cjs-release-sync', 'unpdf', 'tesseract.js'],
  // OCR for scanned PDFs: tesseract.js starts a worker script and loads WebAssembly and language data by path at
  // runtime, which the build's dependency tracing cannot see. The production image copies only the traced files,
  // so name them here. `node scripts/check-standalone-ocr.mjs` checks the built output holds them.
  outputFileTracingIncludes: {
    '/api/v1/knowledge-base': [
      './node_modules/tesseract.js/**/*',
      './node_modules/tesseract.js-core/**/*',
      './node_modules/@tesseract.js-data/{eng,fra,spa,por,ara}/package.json',
      './node_modules/@tesseract.js-data/{eng,fra,spa,por,ara}/4.0.0_best_int/**/*',
      './node_modules/{bmp-js,idb-keyval,is-url,node-fetch,opencollective-postinstall,regenerator-runtime,wasm-feature-detect,zlibjs,whatwg-url,tr46,webidl-conversions}/**/*',
    ],
  },
  async headers() {
    return [{ source: '/(.*)', headers: securityHeaders }]
  },
}

export default nextConfig
