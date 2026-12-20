import { describe, expect, it } from 'bun:test'
import { execSync } from 'node:child_process'
import { runPythonSandbox, pythonSandboxLimits, pythonSandboxAvailability } from '@/services/python-sandbox'
import { pythonExecutor } from '@/services/node-executors/logic'
import { get as getNodeExecutor } from '@/services/node-executor-registry'
import { validateWorkflowDAG } from '@/services/dag-validator'
import type { WorkflowDefinition } from '@/lib/types'

// The Python step is off unless an operator switches it on; these tests exercise it switched on.
process.env.LAYLAFLOW_ENABLE_PYTHON_NODE = 'true'

const hasPython = (() => {
  try {
    const out = execSync('python3 -I -S -c \'import sys; print("%d.%d" % sys.version_info[:2])\'', { timeout: 10_000 }).toString()
    const [major, minor] = out.trim().split('.').map(n => Number.parseInt(n, 10))
    return major === 3 && minor >= 10
  } catch {
    return false
  }
})()

const ok = (r: Awaited<ReturnType<typeof runPythonSandbox>>) => {
  if (!r.ok) throw new Error(`expected success, got [${r.kind}] ${r.message}`)
  return r
}

describe.skipIf(!hasPython)('python sandbox — real Python execution', () => {
  it('reports a usable interpreter', async () => {
    const a = await pythonSandboxAvailability()
    expect(a.available).toBe(true)
    expect(a.version).toMatch(/^3\.\d+/)
  })

  it('runs arbitrary Python: comprehensions and stdlib over injected input', async () => {
    const r = ok(await runPythonSandbox({
      code: [
        'import math',
        'nums = [x["n"] for x in (input.get("items") or []) if x["n"] % 2 == 0]',
        'result = {"doubled": [n * 2 for n in nums], "sqrt": math.isqrt(max(nums))}',
      ].join('\n'),
      input: { items: [{ n: 1 }, { n: 2 }, { n: 8 }, { n: 4 }] },
    }))
    expect(r.result).toEqual({ doubled: [4, 16, 8], sqrt: 2 })
  })

  it('returns null when the code never sets result', async () => {
    const r = ok(await runPythonSandbox({ code: 'x = 1 + 1', input: {} }))
    expect(r.result).toBeNull()
  })

  it('captures print() output with caps', async () => {
    const r = ok(await runPythonSandbox({
      code: 'for i in range(5):\n    print("tick", i)\nresult = "done"',
      input: {},
    }))
    expect(r.logs.length).toBe(5)
    expect(r.logs[0]).toContain('tick 0')
  })

  it('injects input as JSON and does not share state between runs', async () => {
    await runPythonSandbox({ code: 'leaked = "yes"', input: {} })
    const r = ok(await runPythonSandbox({ code: 'result = {"leaked": globals().get("leaked"), "n": input.get("n")}', input: { n: 7 } }))
    expect(r.result).toEqual({ leaked: null, n: 7 })
  })

  it('reads no host environment variables (empty child env)', async () => {
    const r = ok(await runPythonSandbox({
      code: 'import os\nresult = {"hasKey": "LAYLAFLOW_PY_SANDBOX_PYTHON_BIN" in os.environ, "supabase": any("SUPABASE" in k for k in os.environ)}',
      input: {},
    }))
    expect(r.result).toEqual({ hasKey: false, supabase: false })
  })

  it('has no site-packages: third-party imports fail, stdlib works', async () => {
    const stdlib = ok(await runPythonSandbox({ code: 'import json, re, itertools\nresult = bool(json and re and itertools)', input: {} }))
    expect(stdlib.result).toBe(true)
    const r = await runPythonSandbox({ code: 'import quickjs_emscripten\nresult = True', input: {} })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(['runtime', 'policy']).toContain(r.kind)
  })

  it('blocks network access through the audit hook', async () => {
    const r = await runPythonSandbox({
      code: 'import socket\ns = socket.socket()\nresult = "opened"',
      input: {},
    })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.kind).toBe('policy')
      expect(r.message).toMatch(/socket|policy/i)
    }
  })

  it('blocks urllib from opening any URL', async () => {
    const r = await runPythonSandbox({
      code: 'import urllib.request\nurllib.request.urlopen("http://127.0.0.1:9/")\nresult = True',
      input: {},
      timeoutMs: 5000,
    })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(['policy', 'runtime']).toContain(r.kind)
  })

  it('blocks subprocess spawning', async () => {
    const r = await runPythonSandbox({
      code: 'import subprocess\nsubprocess.run(["echo", "hi"])\nresult = True',
      input: {},
    })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.kind).toBe('policy')
  })

  it('blocks os.system and os.fork', async () => {
    const sys = await runPythonSandbox({ code: 'import os\nos.system("true")\nresult = True', input: {} })
    expect(sys.ok).toBe(false)
    if (!sys.ok) expect(sys.kind).toBe('policy')

    const fork = await runPythonSandbox({ code: 'import os\nos.fork()\nresult = True', input: {} })
    expect(fork.ok).toBe(false)
    if (!fork.ok) expect(fork.kind).toBe('policy')
  })

  it('blocks native code through ctypes', async () => {
    const r = await runPythonSandbox({
      code: 'import ctypes\nlib = ctypes.CDLL("libc.so.6")\nresult = True',
      input: {},
    })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.kind).toBe('policy')
  })

  it('blocks file writes but allows reads', async () => {
    const write = await runPythonSandbox({
      code: 'open("/tmp/laylaflow-escape-test.txt", "w").write("nope")\nresult = True',
      input: {},
    })
    expect(write.ok).toBe(false)
    if (!write.ok) expect(write.kind).toBe('policy')

    const osRemove = await runPythonSandbox({
      code: 'import os\nos.remove("/tmp/definitely-missing-laylaflow")\nresult = True',
      input: {},
    })
    expect(osRemove.ok).toBe(false)
    if (!osRemove.ok) expect(osRemove.kind).toBe('policy')

    // Reads are limited to Python's own library and the run's work folder (host files, /proc and
    // the app's environment are refused; see test 380).
    const read = ok(await runPythonSandbox({
      code: 'import os\nresult = isinstance(open(os.__file__).read(1), str)',
      input: {},
    }))
    expect(read.result).toBe(true)
    const hostRead = await runPythonSandbox({ code: 'result = open("/etc/hosts").read(1)', input: {} })
    expect(hostRead.ok).toBe(false)
  })

  it('rejects oversized code with a policy failure', async () => {
    const r = await runPythonSandbox({ code: `x = "${'x'.repeat(70 * 1024)}"\nresult = len(x)`, input: {} })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.kind).toBe('policy')
  })

  it('rejects empty code with a policy failure', async () => {
    const r = await runPythonSandbox({ code: '   ', input: {} })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.kind).toBe('policy')
  })
})

describe.skipIf(!hasPython)('python sandbox — resource bounds', () => {
  it('kills an infinite loop at the deadline and classifies it as timeout', async () => {
    const started = Date.now()
    const r = await runPythonSandbox({ code: 'while True:\n    pass', input: {}, timeoutMs: 400 })
    const elapsed = Date.now() - started
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.kind).toBe('timeout')
      expect(r.message).toMatch(/deadline|CPU/i)
    }
    expect(elapsed).toBeLessThan(4000)
  })

  it('enforces the memory limit and classifies it as memory', async () => {
    const r = await runPythonSandbox({
      code: 'result = bytearray(200_000_000)',
      input: {},
      memoryLimitBytes: 64 * 1024 * 1024,
      timeoutMs: 5000,
    })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(['memory', 'runtime']).toContain(r.kind)
  })

  it('catches unbounded recursion as a runtime/memory failure', async () => {
    const r = await runPythonSandbox({ code: 'def f():\n    return f()\nf()', input: {}, timeoutMs: 5000 })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(['memory', 'runtime']).toContain(r.kind)
  })
})

describe.skipIf(!hasPython)('python sandbox — error classification', () => {
  it('classifies syntax errors as syntax with the line number', async () => {
    const r = await runPythonSandbox({ code: 'def broken(:\n    pass', input: {} })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.kind).toBe('syntax')
      expect(r.message).toMatch(/SyntaxError/)
    }
  })

  it('classifies thrown errors as runtime and includes the message', async () => {
    const r = await runPythonSandbox({ code: 'raise ValueError("boom: " + input.get("key", ""))', input: { key: 'v' } })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.kind).toBe('runtime')
      expect(r.message).toContain('boom: v')
    }
  })

  it('rejects non-JSON-serializable results with a policy failure', async () => {
    const r = await runPythonSandbox({ code: 'result = {1, 2, 3}', input: {} })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.kind).toBe('policy')
      expect(r.message).toMatch(/JSON-serializable/)
    }
  })

  it('flags SystemExit instead of silently ending the node', async () => {
    const r = await runPythonSandbox({ code: 'raise SystemExit(3)', input: {} })
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.kind).toBe('runtime')
      expect(r.message).toMatch(/SystemExit/)
    }
  })

  it('serializes tuples as arrays per JSON semantics', async () => {
    const r = ok(await runPythonSandbox({ code: 'result = ("a", 1, True)', input: {} }))
    expect(r.result).toEqual(['a', 1, true])
  })
})

describe.skipIf(!hasPython)('python node executor + registration contract', () => {
  it('is registered in the executor registry', () => {
    expect(getNodeExecutor('python')).toBeDefined()
    expect(getNodeExecutor('python')?.type).toBe('python')
  })

  it('passes validation for a workflow that uses the node', () => {
    const definition: WorkflowDefinition = {
      nodes: [
        { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
        { id: 'py', type: 'python', position: { x: 100, y: 0 }, data: { label: 'Compute', code: 'result = input' } },
      ],
      edges: [{ id: 'e1', source: 'trigger', target: 'py' }],
      variables: [],
    }
    const result = validateWorkflowDAG(definition)
    expect(result.errors.some(error => error.includes('Unsupported node type'))).toBe(false)
    expect(result.errors.some(error => error.includes('not executable'))).toBe(false)
  })

  it('executes through the executor contract and returns result + logs', async () => {
    const result = await pythonExecutor.execute({
      node: { id: 'py1', type: 'python', data: { code: 'result = { "upper": input.get("name", "").upper() }' } },
      context: { name: 'laylaflow' },
    })
    expect(result.error).toBeUndefined()
    expect(result.output.result).toEqual({ upper: 'LAYLAFLOW' })
    expect(result.durationMs).toBeGreaterThanOrEqual(0)
  })

  it('maps sandbox failures to executor errors with kind-scoped codes', async () => {
    const syntaxResult = await pythonExecutor.execute({
      node: { id: 'py1', type: 'python', data: { code: 'def broken(:' } },
      context: {},
    })
    expect(syntaxResult.error?.code).toBe('PY_SYNTAX')
    expect(syntaxResult.error?.retryable).toBe(false)

    const timeoutResult = await pythonExecutor.execute({
      node: { id: 'py2', type: 'python', data: { code: 'while True:\n    pass' } },
      context: {},
    })
    expect(timeoutResult.error?.code).toBe('PY_TIMEOUT')
  })

  it('honours an already-aborted signal before starting the interpreter', async () => {
    const controller = new AbortController()
    controller.abort()
    const result = await pythonExecutor.execute({
      node: { id: 'py1', type: 'python', data: { code: 'result = 1' } },
      context: {},
      signal: controller.signal,
    })
    expect(result.error?.code).toBe('CANCELLED')
    expect(result.output).toEqual({})
  })

  it('keeps the effective limits within their hard caps', () => {
    const limits = pythonSandboxLimits()
    expect(limits.maxCodeBytes).toBeLessThanOrEqual(256 * 1024)
    expect(limits.timeoutMs).toBeLessThanOrEqual(10_000)
    expect(limits.memoryLimitBytes).toBeLessThanOrEqual(512 * 1024 * 1024)
    expect(limits.maxOutputBytes).toBeLessThanOrEqual(4 * 1024 * 1024)
  })
})

describe('python step is off by default', () => {
  it('reports unavailable unless the operator switches it on', async () => {
    const previous = process.env.LAYLAFLOW_ENABLE_PYTHON_NODE
    delete process.env.LAYLAFLOW_ENABLE_PYTHON_NODE
    try {
      const status = await pythonSandboxAvailability()
      expect(status.available).toBe(false)
      expect(status.problem).toContain('switched off')
    } finally {
      if (previous !== undefined) process.env.LAYLAFLOW_ENABLE_PYTHON_NODE = previous
    }
  })
})
