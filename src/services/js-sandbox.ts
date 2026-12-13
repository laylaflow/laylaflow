/**
 * Sandboxed real-JavaScript execution for the `javascript` node.
 *
 * Engine: QuickJS compiled to WASM (quickjs-emscripten, single-file variant —
 * the VM bytecode ships inline in the package, so the sandbox works inside the
 * Next.js server bundle and the `bun build` worker bundle without any on-disk
 * .wasm asset or native module).
 *
 * Why this is a genuine security boundary (unlike node:vm):
 * - QuickJS has no host bindings: `fetch`, `require`, `process`, timers and
 *   filesystem/network primitives do not exist inside the VM.
 * - Each run gets a fresh context; nothing persists across runs.
 * - A wall-clock deadline is enforced through the runtime interrupt handler,
 *   which QuickJS checks on loop back-edges, function entries AND inside its
 *   regexp engine (verified: catastrophic backtracking is interrupted).
 * - Memory cap + max stack size bound allocation and recursion.
 * - Only JSON passes in (via in-VM JSON.parse of a string literal) and out
 *   (via in-VM JSON.stringify, dumped as one host string). Cyclic results,
 *   functions and BigInt therefore fail inside the VM with clear errors
 *   instead of corrupting host state.
 *
 * Known limits (documented, accepted): QuickJS wall-clock performance is
 * roughly an order of magnitude slower than V8, so heavy bulk transforms
 * should stay on the restricted expression evaluator (`code` node) or on
 * dedicated nodes. The sandbox is for orchestration logic, not data crunching.
 */
import {
  newQuickJSWASMModuleFromVariant,
  type QuickJSContext,
  type QuickJSHandle,
  type QuickJSWASMModule,
} from 'quickjs-emscripten-core'
import RELEASE_SYNC from '@jitl/quickjs-singlefile-cjs-release-sync'
import { sharedSandboxPool } from './js-sandbox-pool'

// ─── Limits (env-overridable within hard caps) ──────────────────────────────

const DEFAULT_MAX_CODE_BYTES = 64 * 1024
const HARD_MAX_CODE_BYTES = 256 * 1024
const DEFAULT_TIMEOUT_MS = 3_000
const HARD_MAX_TIMEOUT_MS = 10_000
const DEFAULT_MEMORY_LIMIT_BYTES = 64 * 1024 * 1024
const HARD_MAX_MEMORY_LIMIT_BYTES = 256 * 1024 * 1024
const DEFAULT_MAX_OUTPUT_BYTES = 1024 * 1024
const HARD_MAX_OUTPUT_BYTES = 4 * 1024 * 1024
const MAX_STACK_BYTES = 1024 * 1024
const MAX_LOGS = 100
const MAX_LOG_CHARS = 1_000
const MAX_ERROR_STACK_CHARS = 2_000

function readByteLimit(envVar: string, fallback: number, hardMax: number): number {
  const raw = process.env[envVar]
  if (!raw) return fallback
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback
  return Math.min(parsed, hardMax)
}

/** Effective default limits, resolved from env within hard caps. */
export function jsSandboxLimits(): {
  maxCodeBytes: number
  timeoutMs: number
  memoryLimitBytes: number
  maxOutputBytes: number
} {
  return {
    maxCodeBytes: readByteLimit('LAYLAFLOW_JS_SANDBOX_MAX_CODE_BYTES', DEFAULT_MAX_CODE_BYTES, HARD_MAX_CODE_BYTES),
    timeoutMs: readByteLimit('LAYLAFLOW_JS_SANDBOX_TIMEOUT_MS', DEFAULT_TIMEOUT_MS, HARD_MAX_TIMEOUT_MS),
    memoryLimitBytes: readByteLimit(
      'LAYLAFLOW_JS_SANDBOX_MEMORY_LIMIT_BYTES',
      DEFAULT_MEMORY_LIMIT_BYTES,
      HARD_MAX_MEMORY_LIMIT_BYTES,
    ),
    maxOutputBytes: readByteLimit('LAYLAFLOW_JS_SANDBOX_MAX_OUTPUT_BYTES', DEFAULT_MAX_OUTPUT_BYTES, HARD_MAX_OUTPUT_BYTES),
  }
}

// ─── Result contract ─────────────────────────────────────────────────────────

export type JsSandboxFailureKind = 'syntax' | 'timeout' | 'memory' | 'runtime' | 'policy'

export interface JsSandboxSuccess {
  ok: true
  result: unknown
  logs: string[]
  durationMs: number
}

export interface JsSandboxFailure {
  ok: false
  kind: JsSandboxFailureKind
  message: string
  logs: string[]
  durationMs: number
}

export type JsSandboxResult = JsSandboxSuccess | JsSandboxFailure

// ─── Module singleton ────────────────────────────────────────────────────────

let modulePromise: Promise<QuickJSWASMModule> | null = null

function loadQuickJS(): Promise<QuickJSWASMModule> {
  if (!modulePromise) {
    modulePromise = newQuickJSWASMModuleFromVariant(RELEASE_SYNC).catch((err) => {
      modulePromise = null // allow a later retry after a transient init failure
      throw err
    })
  }
  return modulePromise
}

// ─── Failure classification ──────────────────────────────────────────────────

interface DumpedException {
  name?: unknown
  message?: unknown
  stack?: unknown
}

function classifyException(
  dumped: DumpedException,
  timeoutMs: number,
): { kind: JsSandboxFailureKind; message: string } {
  const name = String(dumped?.name ?? 'Error')
  const rawMessage = String(dumped?.message ?? 'Unknown sandbox error')
  const stack = typeof dumped?.stack === 'string' ? dumped.stack.slice(0, MAX_ERROR_STACK_CHARS) : ''

  if (/interrupt/i.test(rawMessage)) {
    return { kind: 'timeout', message: `JavaScript execution exceeded the ${timeoutMs}ms deadline` }
  }
  if (/stack.*overflow|too much recursion/i.test(rawMessage) || /stack.*overflow|too much recursion/i.test(stack)) {
    return { kind: 'memory', message: 'JavaScript execution exceeded the sandbox stack limit (unbounded recursion?)' }
  }
  if (/out of memory|memory limit|alloc|string too long/i.test(rawMessage)) {
    return { kind: 'memory', message: 'JavaScript execution exceeded the sandbox memory limit' }
  }
  if (name === 'SyntaxError') {
    return { kind: 'syntax', message: stack ? `SyntaxError: ${rawMessage}\n${stack}` : `SyntaxError: ${rawMessage}` }
  }
  return { kind: 'runtime', message: stack ? `${name}: ${rawMessage}\n${stack}` : `${name}: ${rawMessage}` }
}

// ─── VM construction helpers ─────────────────────────────────────────────────

interface ConsoleCapture {
  logs(): string[]
}

function attachConsole(vm: QuickJSContext): ConsoleCapture {
  const collected: string[] = []
  const renderArgs = (args: QuickJSHandle[]): string => {
    const parts: string[] = []
    for (const arg of args) {
      try {
        const dumped = vm.dump(arg)
        let text: string
        if (typeof dumped === 'string') text = dumped
        else {
          try {
            text = JSON.stringify(dumped) ?? String(dumped)
          } catch {
            text = '[unserializable]'
          }
        }
        parts.push(text.length > MAX_LOG_CHARS ? `${text.slice(0, MAX_LOG_CHARS)}…[truncated]` : text)
      } catch {
        parts.push('[unserializable]')
      } finally {
        arg.dispose()
      }
    }
    return parts.join(' ')
  }

  const makeLevel = (level: string) =>
    vm.newFunction(level, (...args: QuickJSHandle[]) => {
      if (collected.length < MAX_LOGS) {
        collected.push(`${level}: ${renderArgs(args)}`)
      } else {
        for (const arg of args) arg.dispose()
      }
    })

  const consoleHandle = vm.newObject()
  for (const level of ['log', 'info', 'warn', 'error']) {
    const fn = makeLevel(level)
    vm.setProp(consoleHandle, level, fn)
    fn.dispose()
  }
  vm.setProp(vm.global, 'console', consoleHandle)
  consoleHandle.dispose()

  return { logs: () => collected }
}

/** Injects a JSON payload as the VM global `input`. */
function injectInput(vm: QuickJSContext, input: Record<string, unknown>): void {
  const jsonText = JSON.stringify(input ?? {})
  if (jsonText === undefined) throw new Error('Sandbox input is not JSON-serializable')
  // JSON.stringify(<string literal>) safely embeds arbitrary text as one JS string.
  const parsed = vm.unwrapResult(vm.evalCode(`JSON.parse(${JSON.stringify(jsonText)})`))
  vm.setProp(vm.global, 'input', parsed)
  parsed.dispose()
}

function buildWrapper(userCode: string): string {
  return [
    '(function(){',
    '"use strict";',
    'var __ret = (function(){',
    userCode,
    '})();',
    'if (__ret === undefined) return "null";',
    'var __json = JSON.stringify(__ret);',
    'if (__json === undefined) return "null";',
    'return __json;',
    '})()',
  ].join('\n')
}

// ─── Public API ──────────────────────────────────────────────────────────────

/**
 * Public entry. Runs the job on the sandbox worker thread when that is switched on and available, so a
 * runaway loop cannot freeze the server; otherwise (the default) runs it on this thread.
 */
export async function runJsSandbox(params: Parameters<typeof runJsSandboxInline>[0]): Promise<JsSandboxResult> {
  const pool = sharedSandboxPool()
  if (pool) {
    const limits = jsSandboxLimits()
    const timeoutMs = Math.min(Math.max(1, Math.trunc(params.timeoutMs ?? limits.timeoutMs)), HARD_MAX_TIMEOUT_MS)
    const viaWorker = await pool.run({
      code: params.code,
      input: params.input,
      timeoutMs,
      memoryLimitBytes: params.memoryLimitBytes ?? limits.memoryLimitBytes,
      maxOutputBytes: params.maxOutputBytes ?? limits.maxOutputBytes,
    })
    if (viaWorker) return viaWorker
  }
  return runJsSandboxInline(params)
}

/** The sandbox itself, on the calling thread. The worker thread and the fallback path both use this. */
export async function runJsSandboxInline(params: {
  code: string
  input?: Record<string, unknown>
  timeoutMs?: number
  memoryLimitBytes?: number
  maxOutputBytes?: number
}): Promise<JsSandboxResult> {
  const limits = jsSandboxLimits()
  const timeoutMs = Math.min(Math.max(1, Math.trunc(params.timeoutMs ?? limits.timeoutMs)), HARD_MAX_TIMEOUT_MS)
  const memoryLimitBytes = Math.min(
    Math.max(1024, Math.trunc(params.memoryLimitBytes ?? limits.memoryLimitBytes)),
    HARD_MAX_MEMORY_LIMIT_BYTES,
  )
  const maxOutputBytes = Math.min(Math.max(1024, Math.trunc(params.maxOutputBytes ?? limits.maxOutputBytes)), HARD_MAX_OUTPUT_BYTES)

  const startedAt = Date.now()
  const code = params.code
  if (typeof code !== 'string' || !code.trim()) {
    return { ok: false, kind: 'policy', message: 'JavaScript node code is empty', logs: [], durationMs: Date.now() - startedAt }
  }
  if (Buffer.byteLength(code, 'utf8') > limits.maxCodeBytes) {
    return {
      ok: false,
      kind: 'policy',
      message: `JavaScript node code exceeds the ${limits.maxCodeBytes}-byte limit (${Buffer.byteLength(code, 'utf8')} bytes)`,
      logs: [],
      durationMs: Date.now() - startedAt,
    }
  }

  try {
    JSON.stringify(params.input ?? {})
  } catch {
    return {
      ok: false,
      kind: 'policy',
      message: 'Sandbox input is not JSON-serializable',
      logs: [],
      durationMs: Date.now() - startedAt,
    }
  }

  let vm: QuickJSContext | null = null
  let logs: string[] = []
  try {
    const QuickJS = await loadQuickJS()
    vm = QuickJS.newContext()
    vm.runtime.setMemoryLimit(memoryLimitBytes)
    vm.runtime.setMaxStackSize(MAX_STACK_BYTES)
    const deadline = startedAt + timeoutMs
    vm.runtime.setInterruptHandler(() => Date.now() > deadline)

    const capture = attachConsole(vm)
    logs = capture.logs()

    injectInput(vm, params.input ?? {})

    const result = vm.evalCode(buildWrapper(code))
    if (result.error) {
      const dumped = vm.dump(result.error) as DumpedException
      result.error.dispose()
      const { kind, message } = classifyException(dumped, timeoutMs)
      return { ok: false, kind, message, logs, durationMs: Date.now() - startedAt }
    }

    const serialized = vm.dump(result.value)
    result.value.dispose()
    if (typeof serialized !== 'string') {
      return {
        ok: false,
        kind: 'policy',
        message: 'JavaScript node returned a value that is not JSON-serializable (functions and BigInt cannot be returned)',
        logs,
        durationMs: Date.now() - startedAt,
      }
    }

    const outputBytes = Buffer.byteLength(serialized, 'utf8')
    if (outputBytes > maxOutputBytes) {
      return {
        ok: false,
        kind: 'policy',
        message: `JavaScript node result exceeds the ${maxOutputBytes}-byte output limit (${outputBytes} bytes)`,
        logs,
        durationMs: Date.now() - startedAt,
      }
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(serialized)
    } catch {
      return {
        ok: false,
        kind: 'runtime',
        message: 'JavaScript node returned a value that could not be parsed as JSON',
        logs,
        durationMs: Date.now() - startedAt,
      }
    }

    return { ok: true, result: parsed, logs, durationMs: Date.now() - startedAt }
  } catch (err) {
    // Covers host-side failures: module init, unwrapResult throws, glue OOM.
    const message = err instanceof Error ? err.message : 'JavaScript sandbox failed'
    return { ok: false, kind: 'runtime', message: `JavaScript sandbox failed: ${message}`, logs, durationMs: Date.now() - startedAt }
  } finally {
    if (vm) {
      try {
        // The typed API has no undefined reset in this version; a handler that
        // always returns false keeps the runtime free until disposal.
        vm.runtime.setInterruptHandler(() => false)
      } catch {
        /* context may already be unusable after an interrupt; dispose still runs */
      }
      vm.dispose()
    }
  }
}
