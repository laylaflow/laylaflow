#!/usr/bin/env node
// List runtime ops that perform writes (non-GET method or write-shaped key)
// whose description lacks the approval/side-effect hint.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const DIR = 'src/services/connectors'
const SKIP = new Set(['registry.ts','types.ts','provider-error.ts','pagination.ts','probe-diagnostics.ts','oauth-providers.ts','http-client.ts'])
const WRITE_KEY = /^(create|update|delete|send|add|remove|upload|patch|put|post|merge|invite|cancel|refund|approve|reject|restore|archive|append|upsert|grant|revoke|rotate|reply|complete|move|copy|assign|set|mark|publish|deploy|disable|enable|pause|resume|unpin|star|fork|clone|sync|store|track|trigger|identify|tag|untag|mute|unmute|ban|kick|webhook)/
const HINT = /Writes data|Human Approval|side.effect|external effect|Approval/i

for (const f of readdirSync(DIR).sort()) {
  if (!f.endsWith('.ts') || SKIP.has(f)) continue
  const src = readFileSync(join(DIR, f), 'utf8')
  // Capture op blocks: `    <key>: {` ... up to next `    },` at same level (approx: to `^    },$`)
  const blockRe = /^ {4}([a-z0-9_]+): \{\n([\s\S]*?)\n {4}\},$/gm
  let m
  while ((m = blockRe.exec(src)) !== null) {
    const [, key, body] = m
    const writes = /method:\s*'(POST|PUT|PATCH|DELETE)'/.test(body)
    const writeShaped = WRITE_KEY.test(key)
    if (!writes && !writeShaped) continue
    const descM = body.match(/description:\s*'([^']*)'/)
    const desc = descM ? descM[1] : ''
    if (HINT.test(desc)) continue
    console.log(`${f}\t${key}\t${desc.slice(0, 90)}`)
  }
}
