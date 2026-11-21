import { describe, expect, it } from 'bun:test'
import { runJsSandbox, jsSandboxLimits } from '@/services/js-sandbox'
import { javascriptExecutor } from '@/services/node-executors/logic'
import { get as getNodeExecutor } from '@/services/node-executor-registry'
import { validateWorkflowDAG } from '@/services/dag-validator'
import type { WorkflowDefinition } from '@/lib/types'

const ok = (r: Awaited<ReturnType<typeof runJsSandbox>>) => {
  if (!r.ok) throw new Error(`expected success, got [${r.kind}] ${r.message}`)
  return r
}

describe('js sandbox — real JavaScript execution', () => {
  it('runs arbitrary JavaScript: map/filter/reduce over injected input', async () => {
    const r = ok(await runJsSandbox({
      code: [
        'const nums = (input.items || []).map(x => x.n).filter(n => n % 2 === 0)',
        'return { doubled: nums.map(n => n * 2), sum: nums.reduce((a, b) => a + b, 0) }',
      ].join('\n'),
      input: { items: [{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }] },
    }))
    expect(r.result).toEqual({ doubled: [4, 8], sum: 6 })
  })

  it('supports classes, try/catch and template literals (full JS surface)', async () => {
    const r = ok(await runJsSandbox({
      code: [
        'class Splitter {',
        '  constructor(name) { this.name = name }',
        '  parts() { return this.name.split(" ") }',
        '}',
        'let caught = null',
        'try { JSON.parse("{nope") } catch (e) { caught = e.name }',
        'return { parts: new Splitter(input.name).parts(), caught, greeting: `hi ${input.name}` }',
      ].join('\n'),
      input: { name: 'ada lovelace' },
    }))
    expect(r.result).toEqual({ parts: ['ada', 'lovelace'], caught: 'SyntaxError', greeting: 'hi ada lovelace' })
  })

  it('returns null when the code has no explicit return', async () => {
    const r = ok(await runJsSandbox({ code: 'let x = 1 + 1', input: {} }))
    expect(r.result).toBeNull()
  })

  it('captures console output with caps', async () => {
    const r = ok(await runJsSandbox({
      code: 'for (let i = 0; i < 5; i++) console.log("tick", i); return "done"',
      input: {},
    }))
    expect(r.logs.length).toBe(5)
    expect(r.logs[0]).toContain('tick 0')
  })

  it('injects input as JSON and does not share state between runs', async () => {
    await runJsSandbox({ code: 'globalThis.marker = "leaked"', input: {} })
    const r = ok(await runJsSandbox({ code: 'return { marker: typeof marker, n: input.n }', input: { n: 7 } }))
    expect(r.result).toEqual({ marker: 'undefined', n: 7 })
  })

  it('has no host globals: fetch, require, process, timers do not exist', async () => {
    const r = ok(await runJsSandbox({
      code: 'return { fetch: typeof fetch, require: typeof require, process: typeof process, setTimeout: typeof setTimeout, import: typeof importScripts }',
      input: {},
    }))
    expect(r.result).toEqual({ fetch: 'undefined', require: 'undefined', process: 'undefined', setTimeout: 'undefined', import: 'undefined' })
  })

  it('keeps prototype pollution inside the VM', async () => {
    const before = ({} as Record<string, unknown>).polluted
    ok(await runJsSandbox({ code: 'Object.prototype.polluted = "pwned"; return "ok"', input: {} }))
    expect(({} as Record<string, unknown>).polluted).toBe(before)
  })

  it('rejects oversized code with a policy failure', async () => {
    const r = await runJsSandbox({ code: `const s = "${'x'.repeat(70 * 1024)}"; return s`, input: {} })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.kind).toBe('policy')
  })

  it('rejects empty code with a policy failure', async () => {
    const r = await runJsSandbox({ code: '   ', input: {} })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.kind).toBe('policy')
  })
})

describe('js sandbox — resource bounds', () => {
  it('interrupts an infinite loop at the deadline and classifies it as timeout', async () => {
    const started = Date.now()
    const r = await runJsSandbox({ code: 'while (true) {}', input: {}, timeoutMs: 300 })
    const elapsed = Date.now() - started
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.kind).toBe('timeout')
      expect(r.message).toMatch(/deadline/)
    }
    expect(elapsed).toBeLessThan(2500)
  })

  it('interrupts catastrophic regex backtracking (QuickJS checks interrupts inside its regexp engine)', async () => {
    const started = Date.now()
    const r = await runJsSandbox({
      code: "const s = 'a'.repeat(28) + '!'; return /(a+)+$/.test(s)",
      input: {},
      timeoutMs: 400,
    })
    expect(Date.now() - started).toBeLessThan(2500)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.kind).toBe('timeout')
  })

  it('enforces the memory limit and classifies it as memory', async () => {
    const r = await runJsSandbox({
      code: 'let s = "x"; for (let i = 0; i < 30; i++) s = s + s; return s.length',
      input: {},
      memoryLimitBytes: 8 * 1024 * 1024,
      timeoutMs: 5000,
    })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.kind).toBe('memory')
  })

  it('catches unbounded recursion as a stack/memory failure', async () => {
    const r = await runJsSandbox({ code: 'function f() { return f() }\nreturn f()', input: {}, timeoutMs: 5000 })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(['memory', 'runtime']).toContain(r.kind)
  })
})

describe('js sandbox — error classification', () => {
  it('classifies syntax errors as syntax', async () => {
    const r = await runJsSandbox({ code: 'return {{{', input: {} })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.kind).toBe('syntax')
  })

  it('classifies thrown errors as runtime and includes the message', async () => {
    const r = await runJsSandbox({ code: "throw new Error('boom: ' + input.key)", input: { key: 'v' } })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.kind).toBe('runtime')
      expect(r.message).toContain('boom: v')
    }
  })

  it('rejects BigInt results through in-VM JSON.stringify', async () => {
    const r = await runJsSandbox({ code: 'return { big: 1n }', input: {} })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.kind).toBe('runtime')
  })

  it('rejects cyclic return values instead of crashing the host', async () => {
    const r = await runJsSandbox({ code: 'const a = { name: "x" }; a.self = a; return a', input: {} })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.kind).toBe('runtime')
      expect(r.message).toMatch(/cyclic|circular/i)
    }
  })

  it('serializes functions away per JSON semantics (they cannot cross the boundary)', async () => {
    const r = ok(await runJsSandbox({ code: 'return { fn: function () { return 1 }, ok: 2 }', input: {} }))
    expect(r.result).toEqual({ ok: 2 })
  })
})

describe('javascript node executor + registration contract', () => {
  it('is registered in the executor registry', () => {
    expect(getNodeExecutor('javascript')).toBeDefined()
    expect(getNodeExecutor('javascript')?.type).toBe('javascript')
  })

  it('passes validation for a workflow that uses the node', () => {
    const definition: WorkflowDefinition = {
      nodes: [
        { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
        { id: 'js', type: 'javascript', position: { x: 100, y: 0 }, data: { label: 'Compute', code: 'return input' } },
      ],
      edges: [{ id: 'e1', source: 'trigger', target: 'js' }],
      variables: [],
    }
    const result = validateWorkflowDAG(definition)
    expect(result.errors.some(error => error.includes('Unsupported node type'))).toBe(false)
    expect(result.errors.some(error => error.includes('not executable'))).toBe(false)
  })

  it('executes through the executor contract and returns result + logs', async () => {
    const result = await javascriptExecutor.execute({
      node: { id: 'js1', type: 'javascript', data: { code: 'return { upper: input.name.toUpperCase() }' } },
      context: { name: 'laylaflow' },
    })
    expect(result.error).toBeUndefined()
    expect(result.output.result).toEqual({ upper: 'LAYLAFLOW' })
    expect(result.durationMs).toBeGreaterThanOrEqual(0)
  })

  it('maps sandbox failures to executor errors with kind-scoped codes', async () => {
    const timeoutResult = await javascriptExecutor.execute({
      node: { id: 'js1', type: 'javascript', data: { code: 'while (true) {}' } },
      context: {},
    })
    expect(timeoutResult.error?.code).toBe('JS_TIMEOUT')

    const syntaxResult = await javascriptExecutor.execute({
      node: { id: 'js2', type: 'javascript', data: { code: 'return (((' } },
      context: {},
    })
    expect(syntaxResult.error?.code).toBe('JS_SYNTAX')
    expect(syntaxResult.error?.retryable).toBe(false)
  })

  it('honours an already-aborted signal before starting the VM', async () => {
    const controller = new AbortController()
    controller.abort()
    const result = await javascriptExecutor.execute({
      node: { id: 'js1', type: 'javascript', data: { code: 'return 1' } },
      context: {},
      signal: controller.signal,
    })
    expect(result.error?.code).toBe('CANCELLED')
    expect(result.output).toEqual({})
  })

  it('keeps the effective limits within their hard caps', () => {
    const limits = jsSandboxLimits()
    expect(limits.maxCodeBytes).toBeLessThanOrEqual(256 * 1024)
    expect(limits.timeoutMs).toBeLessThanOrEqual(10_000)
    expect(limits.memoryLimitBytes).toBeLessThanOrEqual(256 * 1024 * 1024)
    expect(limits.maxOutputBytes).toBeLessThanOrEqual(4 * 1024 * 1024)
  })
})
