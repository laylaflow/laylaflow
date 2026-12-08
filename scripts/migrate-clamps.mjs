#!/usr/bin/env node
/**
 * Migrate every remaining hand-rolled page-size clamp to the shared
 * clampPageSize helper. Behavior is preserved for valid input and improved
 * for junk (NaN → documented fallback instead of NaN → null on the wire).
 * Also adds the clampPageSize import where missing. Idempotent.
 */
import { readFileSync, writeFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const DIR = 'src/services/connectors'
const SKIP = new Set(['registry.ts', 'types.ts', 'provider-error.ts', 'pagination.ts', 'probe-diagnostics.ts', 'oauth-providers.ts', 'http-client.ts'])

// const limit = Math.min(Math.max(Math.trunc(Number(input.X || input.Y || 50)), 1), 100)
const ASSIGN = /const (\w+) = Math\.min\(Math\.max\(Math\.trunc\(Number\((input\.[A-Za-z_]+(?: \|\| (?:input\.[A-Za-z_]+|\d+))*)\)\), 1\), (\d+)\)/g
// if (input.limit) body.limit = Math.min(Math.max(Math.trunc(Number(input.limit)), 1), 10000)
const COND = /if \((input\.[A-Za-z_]+)\) (\w+)\.(\w+) = Math\.min\(Math\.max\(Math\.trunc\(Number\(\1\)\), 1\), (\d+)\)/g

let totalSites = 0
for (const f of readdirSync(DIR).sort()) {
  if (!f.endsWith('.ts') || SKIP.has(f)) continue
  const path = join(DIR, f)
  let src = readFileSync(path, 'utf8')
  const before = src

  src = src.replace(ASSIGN, (_m, varName, chain, max) => {
    totalSites++
    const parts = chain.split(' || ')
    const fallback = parts.pop() // trailing numeric default
    const expr = parts.join(' || ') // remaining input references (may be empty)
    return `const ${varName} = clampPageSize(${expr || fallback}, { fallback: ${fallback}, max: ${max} })`
  })

  src = src.replace(COND, (_m, inputRef, obj, prop, max) => {
    totalSites++
    return `if (${inputRef}) ${obj}.${prop} = clampPageSize(${inputRef}, { fallback: ${max}, max: ${max} })`
  })

  if (src !== before) {
    if (!/from '\.\/pagination'/.test(src)) {
      src = src.replace(/(import \{ providerStatusFields \} from '\.\/provider-error'\n)/, `$1import { clampPageSize } from './pagination'\n`)
    }
    writeFileSync(path, src)
    console.log(`${f}: migrated`)
  }
}
console.log(`sites migrated: ${totalSites}`)
