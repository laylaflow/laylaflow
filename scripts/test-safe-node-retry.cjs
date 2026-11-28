/* Runtime tests for bounded retry semantics without loading the full app graph. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const ts = require('typescript')
const root = path.resolve(__dirname, '..')
const source = fs.readFileSync(path.join(root, 'src/services/safe-node-retry.ts'), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
const sandbox = { exports: {}, setTimeout, clearTimeout }
vm.runInNewContext(compiled, sandbox, { filename: 'src/services/safe-node-retry.ts' })
const { runWithSafeRetries } = sandbox.exports

;(async () => {
  let calls = 0
  const success = await runWithSafeRetries({
    safeToRetry: true, maxRetries: 3, wait: async () => {},
    run: async () => {
      calls += 1
      return calls < 3
        ? { output: {}, error: { message: 'temporary upstream failure', retryable: true }, durationMs: 10 }
        : { output: { ok: true }, durationMs: 7 }
    },
  })
  assert.equal(calls, 3)
  assert.equal(success.retryCount, 2)
  assert.equal(success.durationMs, 27)
  assert.equal(success.output.ok, true)

  calls = 0
  const unsafe = await runWithSafeRetries({
    safeToRetry: false, maxRetries: 3, wait: async () => {},
    run: async () => { calls += 1; return { output: {}, error: { message: 'ambiguous side effect', retryable: true }, durationMs: 5 } },
  })
  assert.equal(calls, 1)
  assert.equal(unsafe.retryCount, 0)

  calls = 0
  const nonRetryable = await runWithSafeRetries({
    safeToRetry: true, maxRetries: 99, wait: async () => {},
    run: async () => { calls += 1; return { output: {}, error: { message: 'invalid request', retryable: false }, durationMs: 2 } },
  })
  assert.equal(calls, 1)
  assert.equal(nonRetryable.retryCount, 0)

  calls = 0
  const controller = new AbortController()
  const aborted = await runWithSafeRetries({
    safeToRetry: true, maxRetries: 3, signal: controller.signal,
    wait: async () => { controller.abort() },
    run: async () => { calls += 1; return { output: {}, error: { message: 'temporary error', retryable: true }, durationMs: 1 } },
  })
  assert.equal(calls, 1)
  assert.equal(aborted.retryCount, 0)
  assert.equal(aborted.error.code, 'EXECUTION_ABORTED')

  console.log('Safe workflow retry runtime checks passed (4 scenarios).')
})().catch((error) => { console.error(error); process.exitCode = 1 })
