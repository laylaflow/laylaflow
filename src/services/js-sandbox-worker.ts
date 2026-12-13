/**
 * Entry point of the sandbox worker thread. Bundled separately (see the build script) into
 * js-sandbox-worker.js next to server.js. It only receives jobs from js-sandbox-pool.ts.
 */
import { parentPort } from 'node:worker_threads'
import { runJsSandboxInline } from './js-sandbox'

parentPort?.on('message', async (msg: { id: number; params: Parameters<typeof runJsSandboxInline>[0] }) => {
  const result = await runJsSandboxInline(msg.params)
  parentPort?.postMessage({ id: msg.id, result })
})
