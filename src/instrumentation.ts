import { requireValidEnv } from './lib/env'
import { credentialCache } from './services/credential-cache'
import logger from './lib/logger'

/**
 * Next.js instrumentation — runs once when the server starts. Fails fast if
 * required environment variables are missing. Registers graceful shutdown
 * handlers for deployment reliability. Starts background cleanup services.
 *
 * In development without REDIS_URL the execution worker runs inside this same
 * process on the in-memory queue, so a manual run reaches its first node
 * without a separate `bun run worker` process. Production still requires
 * REDIS_URL and the dedicated worker (startExecutionWorker refuses otherwise).
 */
export async function register() {
  requireValidEnv()
  if (typeof process !== 'undefined' && typeof process.on === 'function') {
    process.on('SIGTERM', () => credentialCache.shutdown())
    process.on('SIGINT', () => credentialCache.shutdown())
  }

  if (process.env.NEXT_RUNTIME === 'nodejs' && process.env.NODE_ENV !== 'production' && !process.env.REDIS_URL) {
    void (async () => {
      try {
        const { startExecutionWorker } = await import('./services/execution-worker')
        await startExecutionWorker()
        logger.info('In-process execution worker started (development, in-memory queue)')
      } catch (error) {
        logger.warn({ error }, 'In-process execution worker could not start; runs will stay queued until a worker process runs')
      }
    })()
  }
}
