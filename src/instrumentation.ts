/**
 * Next.js instrumentation. Keep Node-only modules behind the runtime guard:
 * Next compiles instrumentation for Edge as well as Node, and importing the
 * logger/credential cache at module scope pulls node:async_hooks and node:crypto
 * into the Edge bundle.
 */
export async function register() {
  if (typeof process === 'undefined' || process.env.NEXT_RUNTIME !== 'nodejs') return

  const [envModule, cacheModule, loggerModule] = await Promise.all([
    import('./lib/env'),
    import('./services/credential-cache'),
    import('./lib/logger'),
  ])
  envModule.requireValidEnv()
  const { credentialCache } = cacheModule
  const logger = loggerModule.default

  if (typeof process.on === 'function') {
    process.on('SIGTERM', () => credentialCache.shutdown())
    process.on('SIGINT', () => credentialCache.shutdown())
  }

  // In development without REDIS_URL the execution worker runs in this process.
  // Production still requires REDIS_URL and a dedicated worker process.
  if (process.env.NODE_ENV !== 'production' && !process.env.REDIS_URL) {
    try {
      const { startExecutionWorker } = await import('./services/execution-worker')
      await startExecutionWorker()
      logger.info('In-process execution worker started (development, in-memory queue)')
    } catch (error) {
      logger.warn({ error }, 'In-process execution worker could not start; runs will stay queued until a worker process runs')
    }
  }
}
