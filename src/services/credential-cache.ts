import logger from '@/lib/logger'

/**
 * TTL-based credential cache with automatic cleanup.
 * Prevents unbounded memory growth from execution credential caching.
 */

interface CacheEntry<T> {
  value: T
  expiresAt: number
}

class CredentialCache {
  private cache = new Map<string, CacheEntry<unknown>>()
  private readonly defaultTtlMs: number
  private cleanupIntervalMs: number
  private cleanupTimer: ReturnType<typeof setInterval> | null = null

  constructor(options: { defaultTtlMs?: number; cleanupIntervalMs?: number } = {}) {
    this.defaultTtlMs = options.defaultTtlMs || 300_000 // 5 minutes
    this.cleanupIntervalMs = options.cleanupIntervalMs || 60_000 // Clean every 1 minute
    this.startCleanup()
  }

  get<T>(key: string): T | undefined {
    const entry = this.cache.get(key)
    if (!entry) return undefined
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(key)
      return undefined
    }
    return entry.value as T
  }

  set<T>(key: string, value: T, ttlMs?: number): void {
    this.cache.set(key, {
      value,
      expiresAt: Date.now() + (ttlMs || this.defaultTtlMs),
    })
  }

  delete(key: string): boolean {
    return this.cache.delete(key)
  }

  has(key: string): boolean {
    const entry = this.cache.get(key)
    if (!entry) return false
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(key)
      return false
    }
    return true
  }

  get size(): number {
    return this.cache.size
  }

  /** Remove all expired entries immediately */
  purgeExpired(): number {
    const now = Date.now()
    let purged = 0
    for (const [key, entry] of this.cache) {
      if (now > entry.expiresAt) {
        this.cache.delete(key)
        purged++
      }
    }
    if (purged > 0) {
      logger.debug({ purged, remaining: this.cache.size }, 'Credential cache purged expired entries')
    }
    return purged
  }

  /** Clear all entries */
  clear(): void {
    this.cache.clear()
  }

  /** Start automatic cleanup */
  private startCleanup(): void {
    if (this.cleanupTimer) return
    this.cleanupTimer = setInterval(() => {
      this.purgeExpired()
    }, this.cleanupIntervalMs)
    // Allow the Node.js process to exit even if the timer is still running
    if (typeof this.cleanupTimer === 'object' && this.cleanupTimer !== null && 'unref' in this.cleanupTimer) {
      ;(this.cleanupTimer as { unref: () => void }).unref()
    }
  }

  /** Stop automatic cleanup (call on graceful shutdown) */
  shutdown(): void {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer)
      this.cleanupTimer = null
    }
    this.cache.clear()
    logger.info('Credential cache shut down')
  }
}

// Singleton — shared across the application
export const credentialCache = new CredentialCache({
  defaultTtlMs: 300_000, // 5 minutes
  cleanupIntervalMs: 60_000, // Clean every 1 minute
})

export { CredentialCache }