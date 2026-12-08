import { describe, expect, it } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

// The Next bundler cannot resolve import(expression) or require(expression). On the web server it throws
// "Cannot find module as expression is too dynamic" the first time that line runs, long after the build passed.
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === '__tests__' || name === 'node_modules' ? [] : sourceFiles(path)
    return /\.(ts|tsx)$/.test(name) ? [path] : []
  })
}

describe('server code never imports a computed module name', () => {
  it('has no import() or require() with a non-literal argument', () => {
    const bad: string[] = []
    for (const file of sourceFiles('src')) {
      const lines = readFileSync(file, 'utf8').split('\n')
      lines.forEach((line, index) => {
        if (/^\s*(\/\/|\*)/.test(line)) return
        if (/\b(import|require)\(\s*[^'"`)\s]/.test(line)) bad.push(`${file}:${index + 1}`)
      })
    }
    expect(bad).toEqual([])
  })

  it('safe-fetch resolves node:https and node:http with literal imports', () => {
    const source = readFileSync('src/lib/safe-fetch.ts', 'utf8')
    expect(source).toContain("await import('node:https')")
    expect(source).toContain("await import('node:http')")
  })
})
