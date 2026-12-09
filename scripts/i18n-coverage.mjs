#!/usr/bin/env node
// Reports how much of the interface is translated: which components use the i18n hook and, for those that do
// not, a rough count of hard-coded English strings (JSX text, placeholder/title/aria-label, toast messages).
// Usage: node scripts/i18n-coverage.mjs [--top 25] [--json]
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..', 'src', 'components')
const top = Number(process.argv[process.argv.indexOf('--top') + 1]) || 25
const asJson = process.argv.includes('--json')

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) return walk(p)
    return e.name.endsWith('.tsx') && !p.includes(`${path.sep}ui${path.sep}`) ? [p] : []
  })
}

const JSX_TEXT = />\s*([A-Z][A-Za-z0-9 ,'’&./:!?-]{3,}?)\s*</g
const ATTR = /(?:placeholder|title|aria-label)="([A-Za-z][^"{}]{3,})"/g
const TOAST = /toast\.(?:success|error|info|warning)\(\s*['"`]([^'"`]{3,})/g
const count = (re, s) => [...s.matchAll(re)].length

const rows = walk(root).map(file => {
  const src = fs.readFileSync(file, 'utf8')
  const uses = src.includes('useI18n')
  const strings = count(JSX_TEXT, src) + count(ATTR, src) + count(TOAST, src)
  return { file: path.relative(path.resolve(root, '..', '..'), file), translated: uses, strings }
})

const done = rows.filter(r => r.translated)
const todo = rows.filter(r => !r.translated && r.strings > 0).sort((a, b) => b.strings - a.strings)
const summary = {
  components: rows.length,
  usingI18n: done.length,
  withEnglishOnlyText: todo.length,
  englishStringsRemaining: todo.reduce((n, r) => n + r.strings, 0),
  biggest: todo.slice(0, top),
}
if (asJson) console.log(JSON.stringify(summary, null, 2))
else {
  console.log(`${summary.usingI18n}/${summary.components} components use the translation hook`)
  console.log(`${summary.withEnglishOnlyText} others still hold English-only text (~${summary.englishStringsRemaining} strings, rough count)`)
  console.log(`\nLargest remaining:`)
  for (const r of summary.biggest) console.log(`  ${String(r.strings).padStart(4)}  ${r.file}`)
}
