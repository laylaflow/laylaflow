import { requireValidEnv } from './lib/env'
import { credentialCache } from './services/credential-cache'

/**
 * Next.js instrumentation — runs once when the server starts.
 * Fails fast if required environment variables are missing.
 * Registers graceful shutdown handlers for deployment reliability.
 * Starts background cleanup services.
 */
export async function register() {
  requireValidEnv()
  // Guard process.on for Edge runtime compatibility — Edge does not support
  // process.on (SIGTERM/SIGINT). These handlers only run in the Node.js server.
  if (typeof process !== 'undefined' && typeof process.on === 'function') {
    process.on('SIGTERM', () => credentialCache.shutdown())
    process.on('SIGINT', () => credentialCache.shutdown())
  }
}
