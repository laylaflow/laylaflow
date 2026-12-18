import { applyFieldMapping, readMappedValue } from '@/lib/field-mapper'
import { safeEval, SafeEvalError } from '../safe-evaluator'
import { runJsSandbox } from '../js-sandbox'
import { runPythonSandbox } from '../python-sandbox'
import { sharedSandboxBudget, sandboxBusyMessage, SANDBOX_BUSY_CODE } from '../sandbox-budget'
import type { NodeExecutor } from './types'

export const conditionExecutor: NodeExecutor = {
  type: 'condition',
  async execute({ node, context, signal: _signal }) {
    const { condition } = node.data as Record<string, unknown>
    let result = false
    if (typeof condition === 'string') {
      try {
        result = !!safeEval(condition, context)
      } catch (err) {
        return {
          output: {},
          error: {
            message: err instanceof SafeEvalError ? err.message : 'Condition evaluation failed',
            code: 'INVALID_CONDITION',
            retryable: false,
          },
          durationMs: 0,
        }
      }
    } else {
      result = !!condition
    }
    return { output: { branch: result ? 'true' : 'false', result }, durationMs: 0 }
  },
}

const MAX_VARIABLES_PER_STEP = 50
const FORBIDDEN_VARIABLE_NAMES = new Set(['__proto__', 'constructor', 'prototype'])

export const setVariableExecutor: NodeExecutor = {
  type: 'set_variable',
  async execute({ node, context }) {
    const data = node.data as Record<string, unknown>
    // Several variables in one step: variables: [{ name, value }, ...]. Values are already resolved by the engine.
    if (Array.isArray(data.variables)) {
      if (data.variables.length > MAX_VARIABLES_PER_STEP) {
        return { output: {}, error: { message: `A set-variable step can set at most ${MAX_VARIABLES_PER_STEP} variables`, code: 'VARIABLES_TOO_MANY', retryable: false }, durationMs: 0 }
      }
      const values: Record<string, unknown> = {}
      for (const item of data.variables) {
        const name = item && typeof item === 'object' ? (item as Record<string, unknown>).name : undefined
        if (typeof name !== 'string' || name.trim() === '' || name.length > 120 || FORBIDDEN_VARIABLE_NAMES.has(name)) {
          return { output: {}, error: { message: 'Each variable needs a name (text, up to 120 characters)', code: 'VARIABLE_NAME_INVALID', retryable: false }, durationMs: 0 }
        }
        const value = (item as Record<string, unknown>).value
        values[name] = value === undefined ? '' : value
      }
      const result = { ...context, ...values }
      return { output: { values, context: result }, durationMs: 0 }
    }
    const { variableName, value } = data
    const resolved = value === undefined ? '' : value
    const result = { ...context, [String(variableName)]: resolved }
    return { output: { value: resolved, context: result }, durationMs: 0 }
  },
}

// ─── Safe Code Executor ───────────────────────────────────
// Uses a proper tokenizer + recursive-descent parser/evaluator.
// NO eval(), NO new Function(), NO dynamic code execution.
// See safe-evaluator.ts for full documentation of supported syntax.

export const codeExecutor: NodeExecutor = {
  type: 'code',
  async execute({ node, context }) {
    const { code, language = 'javascript' } = node.data as Record<string, unknown>
    const codeStr = String(code)

    if (language !== 'javascript') {
      return {
        output: {},
        error: { message: `Unsupported language: ${language}. Only 'javascript' (safe data-transform DSL) is supported.`, retryable: false },
        durationMs: 0,
      }
    }

    const start = Date.now()
    try {
      const result = safeEval(codeStr, context)
      return { output: { result }, durationMs: Date.now() - start }
    } catch (err) {
      return {
        output: {},
        error: {
          message: err instanceof Error ? err.message : 'Code execution error',
          code: 'CODE_ERROR',
          retryable: false,
        },
        durationMs: Date.now() - start,
      }
    }
  },
}

// ─── Sandboxed JavaScript Executor ─────────────────────────────────────────
// Real JavaScript executed inside the QuickJS WASM VM (src/services/js-sandbox.ts).
// Input is the execution context (same contract as the restricted `code`
// evaluator): users read `input.triggerData`, prior step variables, etc.
// The returned value lands in `output.result`; captured console lines land in
// `output.logs` for the run timeline. The abort signal is honoured before the
// run starts; inside the VM the wall-clock deadline (default 3s, hard cap 10s)
// bounds worst-case latency, so cancellation latency is bounded by design.

export const javascriptExecutor: NodeExecutor = {
  type: 'javascript',
  async execute({ node, context, signal, orgId }) {
    const { code } = node.data as Record<string, unknown>
    const codeStr = typeof code === 'string' ? code : String(code ?? '')

    if (signal?.aborted) {
      return {
        output: {},
        error: { message: 'Execution cancelled', code: 'CANCELLED', retryable: false },
        durationMs: 0,
      }
    }

    const budget = sharedSandboxBudget()
    if (orgId) {
      const gate = budget.check(orgId)
      if (!gate.allowed) {
        return { output: {}, error: { message: sandboxBusyMessage(gate.retryAfterMs), code: SANDBOX_BUSY_CODE, retryable: true }, durationMs: 0 }
      }
    }
    const result = await runJsSandbox({ code: codeStr, input: context })
    if (orgId) budget.record(orgId, result.durationMs)
    if (!result.ok) {
      return {
        output: {},
        error: { message: result.message, code: `JS_${result.kind.toUpperCase()}`, retryable: false },
        durationMs: result.durationMs,
      }
    }
    return {
      output: { result: result.result, logs: result.logs },
      durationMs: result.durationMs,
    }
  },
}

// ─── Sandboxed Python Executor ────────────────────────────────────────
// Real CPython executed as a hardened subprocess (src/services/python-sandbox.ts).
// Same contract as the JavaScript node: `input` holds the execution context,
// the global `result` variable becomes output.result, print() lines land in
// output.logs. The abort signal is honoured before the run starts; inside the
// child, audit hooks + rlimits + the parent wall-clock deadline bound it.

export const pythonExecutor: NodeExecutor = {
  type: 'python',
  async execute({ node, context, signal, orgId }) {
    const { code } = node.data as Record<string, unknown>
    const codeStr = typeof code === 'string' ? code : String(code ?? '')

    if (signal?.aborted) {
      return {
        output: {},
        error: { message: 'Execution cancelled', code: 'CANCELLED', retryable: false },
        durationMs: 0,
      }
    }

    const budget = sharedSandboxBudget()
    if (orgId) {
      const gate = budget.check(orgId)
      if (!gate.allowed) {
        return { output: {}, error: { message: sandboxBusyMessage(gate.retryAfterMs), code: SANDBOX_BUSY_CODE, retryable: true }, durationMs: 0 }
      }
    }
    const result = await runPythonSandbox({ code: codeStr, input: context })
    if (orgId) budget.record(orgId, result.durationMs)
    if (!result.ok) {
      return {
        output: {},
        error: { message: result.message, code: `PY_${result.kind.toUpperCase()}`, retryable: false },
        durationMs: result.durationMs,
      }
    }
    return {
      output: { result: result.result, logs: result.logs },
      durationMs: result.durationMs,
    }
  },
}

export const delayExecutor: NodeExecutor = {
  type: 'delay',
  async execute({ node, signal }) {
    const { seconds = 1 } = node.data as Record<string, unknown>
    const ms = Math.max(0, Math.min(Number(seconds) * 1000, 300000))
    const start = Date.now()
    if (signal?.aborted) throw new Error('Execution cancelled')
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { cleanup(); resolve() }, ms)
      const onAbort = () => { clearTimeout(timer); cleanup(); reject(new Error('Execution cancelled')) }
      const cleanup = () => signal?.removeEventListener('abort', onAbort)
      signal?.addEventListener('abort', onAbort, { once: true })
    })
    return { output: { delayedAt: new Date().toISOString() }, durationMs: Date.now() - start }
  },
}

export const transformExecutor: NodeExecutor = {
  type: 'transform',
  async execute({ node, context }) {
    const { variableName, value } = node.data as Record<string, unknown>
    const resolved = value === undefined ? '' : value
    return {
      output: { [String(variableName || 'result')]: resolved, context: { ...context, [String(variableName || 'result')]: resolved } },
      durationMs: 0,
    }
  },
}

function deepMergeValues(target: Record<string, unknown>, source: Record<string, unknown>): Record<string, unknown> {
  const result = { ...target }
  for (const [key, value] of Object.entries(source)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue
    const existing = result[key]
    if (existing && value && typeof existing === 'object' && typeof value === 'object' && !Array.isArray(existing) && !Array.isArray(value)) {
      result[key] = deepMergeValues(existing as Record<string, unknown>, value as Record<string, unknown>)
    } else {
      result[key] = value
    }
  }
  return result
}

const JOIN_MAX_ROWS = 10_000

function rowsOf(value: Record<string, unknown>): Record<string, unknown>[] {
  const list = Array.isArray(value.items) ? value.items : Array.isArray(value.result) ? value.result : Array.isArray(value.merged) ? value.merged : []
  return list.filter((row): row is Record<string, unknown> => !!row && typeof row === 'object' && !Array.isArray(row))
}

/**
 * Join two lists on a matching field, like a spreadsheet lookup. The first connected branch is the left list and the
 * second is the right list. A row with no value in the key field never matches. When both sides have the same
 * field name, the right side's value wins (the key itself is the same on both).
 */
function joinInputs(data: Record<string, unknown>, inputs: { nodeId: string; output: Record<string, unknown> }[]) {
  const fail = (message: string, code: string) => ({ output: {}, error: { message, code, retryable: false }, durationMs: 0 })
  if (inputs.length < 2) return fail('Join needs two connected branches: the first is the left list and the second is the right list', 'MERGE_JOIN_INPUTS')
  const leftKey = String(data.joinKey ?? '').trim()
  const rightKey = String(data.joinKeyRight ?? '').trim() || leftKey
  if (!leftKey) return fail('Join needs the name of the field to match on', 'MERGE_JOIN_KEY')
  const type = ['inner', 'left', 'outer', 'left_only'].includes(String(data.joinType)) ? String(data.joinType) : 'inner'
  const left = rowsOf(inputs[0].output)
  const right = rowsOf(inputs[1].output)
  if (left.length > JOIN_MAX_ROWS || right.length > JOIN_MAX_ROWS) return fail(`Join handles up to ${JOIN_MAX_ROWS} rows on each side`, 'MERGE_JOIN_TOO_LARGE')
  const keyOf = (row: Record<string, unknown>, key: string): string | null => {
    const value = row[key]
    return value === undefined || value === null || typeof value === 'object' ? null : String(value)
  }
  const rightByKey = new Map<string, Record<string, unknown>[]>()
  for (const row of right) {
    const key = keyOf(row, rightKey)
    if (key === null) continue
    const list = rightByKey.get(key)
    if (list) list.push(row)
    else rightByKey.set(key, [row])
  }
  const matchedRight = new Set<Record<string, unknown>>()
  const merged: Record<string, unknown>[] = []
  let matched = 0
  let leftOnly = 0
  for (const row of left) {
    const key = keyOf(row, leftKey)
    const partners = key === null ? undefined : rightByKey.get(key)
    if (partners && partners.length > 0) {
      for (const partner of partners) {
        matchedRight.add(partner)
        matched += 1
        if (type !== 'left_only') merged.push({ ...row, ...partner })
      }
    } else {
      leftOnly += 1
      if (type === 'left' || type === 'outer' || type === 'left_only') merged.push({ ...row })
    }
  }
  const rightOnly = right.filter(row => !matchedRight.has(row))
  if (type === 'outer') merged.push(...rightOnly.map(row => ({ ...row })))
  return { output: { merged, sources: inputs.map(item => item.nodeId), matched, leftOnly, rightOnly: rightOnly.length, count: merged.length }, durationMs: 0 }
}

export const mergeExecutor: NodeExecutor = {
  type: 'merge',
  async execute({ node, incoming = [] }) {
    const inputs = incoming.filter(item => item.output && typeof item.output === 'object')
    if (inputs.length === 0) return { output: {}, error: { message: 'Merge requires at least one successful upstream output', code: 'MERGE_INPUTS_EMPTY', retryable: false }, durationMs: 0 }
    const mode = String(node.data.mode || 'append')
    const values = inputs.map(item => item.output)
    if (mode === 'merge') {
      const merged = values.reduce((result, value) => deepMergeValues(result, value), {} as Record<string, unknown>)
      return { output: { merged, sources: inputs.map(item => item.nodeId) }, durationMs: 0 }
    }
    if (mode === 'first') {
      // The first branch in the order the run finished them. The run does its steps one after another,
      // so this is not a race: it simply keeps one result when several branches ran.
      const [winner] = inputs
      return { output: { merged: winner.output, source: winner.nodeId, sources: [winner.nodeId], ignored: inputs.slice(1).map(item => item.nodeId) }, durationMs: 0 }
    }
    if (mode === 'by_source') {
      // One entry per branch that ran, keyed by the step it came from, so branches that use the same
      // field names (both return "name") never overwrite each other.
      const bySource = Object.fromEntries(inputs.map(item => [item.nodeId, item.output] as const))
      return { output: { merged: bySource, sources: inputs.map(item => item.nodeId), count: inputs.length }, durationMs: 0 }
    }
    if (mode === 'zip') {
      const arrays = values.map(value => Array.isArray(value.items) ? value.items : Array.isArray(value.result) ? value.result : Array.isArray(value.merged) ? value.merged : [])
      const length = Math.max(0, ...arrays.map(items => items.length))
      const zipped = Array.from({ length }, (_, index) => Object.fromEntries(arrays.map((items, sourceIndex) => [`source${sourceIndex + 1}`, items[index]] as const).filter(([, value]) => value !== undefined)))
      return { output: { merged: zipped, sources: inputs.map(item => item.nodeId) }, durationMs: 0 }
    }
    if (mode === 'join') return joinInputs(node.data as Record<string, unknown>, inputs)
    const appended = values.flatMap(value => Array.isArray(value.items) ? value.items : [value])
    return { output: { merged: appended, sources: inputs.map(item => item.nodeId) }, durationMs: 0 }
  },
}

export const routerExecutor: NodeExecutor = {
  type: 'router',
  async execute({ node, context }) {
    const expression = String(node.data.expression || node.data.condition || 'true')
    try {
      const route = String(safeEval(expression, context) || node.data.defaultRoute || 'primary')
      const configuredRoutes = String(node.data.routes || 'primary,secondary').split(',').map(value => value.trim()).filter(Boolean)
      if (!configuredRoutes.includes(route)) return { output: {}, error: { message: `Router selected unconfigured route: ${route}`, code: 'ROUTER_ROUTE_INVALID', retryable: false }, durationMs: 0 }
      return { output: { branch: route, route }, durationMs: 0 }
    } catch (error) {
      return { output: {}, error: { message: error instanceof Error ? error.message : 'Router evaluation failed', code: 'ROUTER_ERROR', retryable: false }, durationMs: 0 }
    }
  },
}

export const iteratorExecutor: NodeExecutor = {
  type: 'iterator',
  async execute({ node, context }) {
    const raw = node.data.items
    let value: unknown
    try { value = typeof raw === 'string' && raw ? safeEval(raw, context) : raw } catch (error) { return { output:{}, error:{message:error instanceof Error?error.message:'Invalid iterator expression',code:'ITERATOR_EXPRESSION',retryable:false},durationMs:0 } }
    const items = Array.isArray(value) ? value : []
    return { output: { items, count: items.length, first: items[0] ?? null }, durationMs: 0 }
  },
}

export const aggregatorExecutor: NodeExecutor = {
  type: 'aggregator',
  async execute({ node, context }) {
    const source = String(node.data.source || '')
    let raw: unknown
    try { raw = source ? safeEval(source, context) : context } catch (error) { return { output:{}, error:{message:error instanceof Error?error.message:'Invalid aggregator expression',code:'AGGREGATOR_EXPRESSION',retryable:false},durationMs:0 } }
    const items = Array.isArray(raw) ? raw : []
    const groupBy = String(node.data.groupBy || '')
    const groups: Record<string, unknown[]> = {}
    if (groupBy) for (const item of items) { const key = String((item as Record<string, unknown>)?.[groupBy] ?? 'undefined'); (groups[key] ||= []).push(item) }
    return { output: { items, count: items.length, groups }, durationMs: 0 }
  },
}

export const formulaExecutor: NodeExecutor = {
  type: 'formula',
  async execute({ node, context }) {
    const expression = String(node.data.expression || '')
    if (!expression) return { output: {}, error: { message: 'Formula expression is required', code: 'FORMULA_REQUIRED', retryable: false }, durationMs: 0 }
    try { return { output: { result: safeEval(expression, context) }, durationMs: 0 } }
    catch (error) { return { output: {}, error: { message: error instanceof Error ? error.message : 'Formula failed', code: 'FORMULA_ERROR', retryable: false }, durationMs: 0 } }
  },
}

export const mapperExecutor: NodeExecutor = {
  type: 'mapper',
  async execute({ node, context }) {
    const mappingRaw = node.data.mapping
    let mapping: Record<string, unknown> = {}
    try {
      mapping = typeof mappingRaw === 'string' ? JSON.parse(mappingRaw) : (mappingRaw as Record<string, unknown>) || {}
    } catch {
      return { output: {}, error: { message: 'This mapping is not valid. Rebuild the field mapping in the step editor and test it again.', code: 'MAPPING_INVALID', retryable: false }, durationMs: 0 }
    }
    let input: unknown
    try {
      input = node.data.input ? (typeof node.data.input === 'string' ? safeEval(String(node.data.input), context) : node.data.input) : context
    } catch {
      return { output: {}, error: { message: 'Could not read the source data for this mapping. Check that the previous step returned the expected field.', code: 'MAPPER_INPUT', retryable: false }, durationMs: 0 }
    }
    try {
      const result = applyFieldMapping(input, mapping)
      const requiredFields = Array.isArray(node.data.requiredFields)
        ? node.data.requiredFields.filter((field): field is string => typeof field === 'string' && field.trim().length > 0).slice(0, 50)
        : []
      const fieldLabels = node.data.fieldLabels && typeof node.data.fieldLabels === 'object' && !Array.isArray(node.data.fieldLabels)
        ? node.data.fieldLabels as Record<string, unknown>
        : {}
      for (const field of requiredFields) {
        const value = readMappedValue(result, field)
        const labelValue = fieldLabels[field]
        const label = typeof labelValue === 'string' && labelValue.trim() ? labelValue.trim().slice(0, 100) : field.replace(/[._]/g, ' ')
        if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
          return { output: {}, error: { message: `Expected text for ${label}, but received an empty cell. Check the upstream field or mapping.`, code: 'MAPPING_REQUIRED_FIELD_EMPTY', retryable: false }, durationMs: 0 }
        }
        if (typeof value !== 'string') {
          return { output: {}, error: { message: `Expected text for ${label}, but received a non-text value. Convert the source to text in the mapping.`, code: 'MAPPING_REQUIRED_FIELD_TYPE', retryable: false }, durationMs: 0 }
        }
      }
      return { output: { result }, durationMs: 0 }
    } catch {
      return { output: {}, error: { message: 'Could not map the expected fields. Check the source and destination field names in this step.', code: 'MAPPING_INVALID', retryable: false }, durationMs: 0 }
    }
  },
}


// ─── Utility nodes ──────────────────────────────────────────────────────────
export const noopExecutor: NodeExecutor = {
  type: 'noop',
  async execute({ incoming = [], context }) {
    const previous = incoming.length > 0 ? incoming[incoming.length - 1].output : context
    return { output: { result: previous, passedThrough: true }, durationMs: 0 }
  },
}

const DEBUG_SECRET_KEY = /(?:authorization|cookie|password|passwd|secret|token|api[_-]?key|private[_-]?key|access[_-]?key)/i

function redactDebugValue(value: unknown, depth: number, seen: WeakSet<object>): unknown {
  if (depth < 0) return '[Max depth]'
  if (value === null || typeof value !== 'object') {
    if (typeof value === 'string') return value.length > 4000 ? value.slice(0, 4000) + '…[truncated]' : value
    return value
  }
  if (seen.has(value)) return '[Circular]'
  // Track only the current recursion path. Shared references are valid data and
  // should be rendered twice; only an actual ancestor cycle is circular.
  seen.add(value)
  try {
    if (Array.isArray(value)) return value.slice(0, 100).map(item => redactDebugValue(item, depth - 1, seen))
    const result: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(value as Record<string, unknown>).slice(0, 100)) {
      result[key] = DEBUG_SECRET_KEY.test(key) ? '[REDACTED]' : redactDebugValue(child, depth - 1, seen)
    }
    return result
  } finally {
    seen.delete(value)
  }
}

export const debugExecutor: NodeExecutor = {
  type: 'debug',
  async execute({ node, context, incoming = [], signal }) {
    if (signal?.aborted) return { output: {}, error: { message: 'Debug snapshot cancelled', code: 'CANCELLED', retryable: false }, durationMs: 0 }
    // maxDepth (1 to 6, default 4) is how many object levels the snapshot descends. When the
    // limit is reached, the properties of the object at that level are replaced with "[Max depth]".
    const configuredDepth = Number(node.data.maxDepth ?? 4)
    const maxDepth = Number.isFinite(configuredDepth) ? Math.max(1, Math.min(6, Math.floor(configuredDepth))) : 4
    const source = node.data.includeContext === false ? (incoming[incoming.length - 1]?.output ?? {}) : context
    const snapshot = redactDebugValue(source, maxDepth, new WeakSet())
    const keys = source && typeof source === 'object' && !Array.isArray(source) ? Object.keys(source as object).slice(0, 100) : []
    return { output: { snapshot, keys, capturedAt: new Date().toISOString() }, durationMs: 0 }
  },
}
