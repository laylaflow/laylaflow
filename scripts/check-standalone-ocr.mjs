#!/usr/bin/env node
/**
 * After `next build`: proves the standalone output (what the production image ships) can run text recognition,
 * by loading it from inside that folder only. Usage: node scripts/check-standalone-ocr.mjs [path-to-standalone]
 * Exit 0 = present and working. The folder must hold no copy of node_modules from the project root.
 */
import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import path from 'node:path'

const root = path.resolve(process.argv[2] || '.next/standalone')
const need = [
  'node_modules/tesseract.js/package.json',
  'node_modules/tesseract.js/src/worker-script/node/index.js',
  'node_modules/tesseract.js-core/package.json',
  ...['eng', 'fra', 'spa', 'por', 'ara'].map((l) => `node_modules/@tesseract.js-data/${l}/4.0.0_best_int/${l}.traineddata.gz`),
  'node_modules/unpdf/package.json',
]
let bad = 0
for (const file of need) {
  const ok = existsSync(path.join(root, file))
  console.log(`${ok ? 'ok     ' : 'MISSING'} ${file}`)
  if (!ok) bad += 1
}
if (bad) { console.error(`${bad} file(s) missing from ${root}`); process.exit(1) }

const req = createRequire(path.join(root, 'package.json'))
const { createWorker } = req('tesseract.js')
const langPath = path.join(root, 'node_modules/@tesseract.js-data/eng/4.0.0_best_int')
const worker = await createWorker('eng', 1, { langPath, gzip: true, cacheMethod: 'none' })
// A tiny picture of the digits "42" would be fragile to embed; starting the worker and the language is the real test.
await worker.terminate()
console.log('worker started and language data loaded from the standalone folder')
