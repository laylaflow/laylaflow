import logger from '@/lib/logger'

/**
 * Circuit breaker for external API calls.
 * Prevents cascading failures when a third-party service is down.
 *
 * States:
 *   CLOSED  — normal operation, requests pass through
 *   OPEN    — all requests fail fast (service is down)
 *   HALF_OPEN — allow one probe request to test if service recovered
 *
 * Transitions:
 *   CLOSED → OPEN: when failureCount reaches threshold
 *   OPEN → HALF_OPEN: after resetTimeout expires
 *   HALF_OPEN → CLOSED: if probe request succeeds
 *   HALF_OPEN → OPEN: if probe request fails
 */

export interface CircuitBreakerConfig {
  failureThreshold: number  // failures before opening (default: 5)
  resetTimeoutMs: number     // ms before trying half-open (default: 30000)
  halfOpenMaxProbes: number // probes in half-open state (default: 1)
}

export type CircuitState = 'CLOSED' | 'OPEN' | 'HALF_OPEN'

interface CircuitStats {
  state: CircuitState
  failures: number
  successes: number
  lastFailure: string | null
  lastSuccess: string | null
  openedAt: string | null
}

const DEFAULT_CONFIG: CircuitBreakerConfig = {
  failureThreshold: 5,
  resetTimeoutMs: 30_000,
  halfOpenMaxProbes: 1,
}

class CircuitBreaker {
  private state: CircuitState = 'CLOSED'
  private failures = 0
  private successes = 0
  private lastFailureTime: number | null = null
  private lastSuccessTime: number | null = null
  private openedAt: number | null = null
  private halfOpenProbes = 0
  private halfOpenSuccesses = 0
  private readonly config: CircuitBreakerConfig

  constructor(config: Partial<CircuitBreakerConfig> = {}) {
    this.config = { ...DEFAULT_CONFIG, ...config }
  }

  /**
   * Execute a request through the circuit breaker.
   * Returns the result on success, or throws on failure.
   * In OPEN state, throws immediately without calling fn.
   */
  async execute<T>(
    key: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    this.transition()

    if (this.state === 'OPEN') {
      logger.warn(
        { key, state: this.state, failures: this.failures, openedAt: this.openedAt },
        'Circuit breaker OPEN — request rejected',
      )
      throw new CircuitOpenError(key)
    }
    if (this.state === 'HALF_OPEN') {
      if (this.halfOpenProbes >= this.config.halfOpenMaxProbes) {
        throw new CircuitOpenError(key)
      }
      this.halfOpenProbes++
    }

    try {
      const result = await fn()
      this.recordSuccess(key)
      return result
    } catch (err) {
      this.recordFailure(key)
      throw err
    }
  }

  private transition(): void {
    if (this.state === 'OPEN' && this.openedAt) {
      const elapsed = Date.now() - this.openedAt
      if (elapsed >= this.config.resetTimeoutMs) {
        this.state = 'HALF_OPEN'
        this.halfOpenProbes = 0
        this.halfOpenSuccesses = 0
        logger.info(
          { elapsed },
          'Circuit breaker transitioning to HALF_OPEN',
        )
      }
    }
  }

  private recordSuccess(key: string): void {
    this.failures = 0
    this.successes++
    this.lastSuccessTime = Date.now()

    if (this.state === 'HALF_OPEN') {
      this.halfOpenSuccesses++
      if (this.halfOpenSuccesses >= this.config.halfOpenMaxProbes) {
        this.state = 'CLOSED'
        this.halfOpenProbes = 0
        this.halfOpenSuccesses = 0
        logger.info({ key }, 'Circuit breaker CLOSED — service recovered')
      }
    }
  }

  private recordFailure(key: string): void {
    this.failures++
    this.lastFailureTime = Date.now()

    if (this.state === 'HALF_OPEN') {
      this.halfOpenProbes = 0
      this.halfOpenSuccesses = 0
      this.state = 'OPEN'
      this.openedAt = Date.now()
      logger.warn({ key, failures: this.failures }, 'Circuit breaker OPEN again — probe failed')
    } else if (this.state === 'CLOSED' && this.failures >= this.config.failureThreshold) {
      this.state = 'OPEN'
      this.openedAt = Date.now()
      logger.error(
        { key, failures: this.failures, threshold: this.config.failureThreshold },
        'Circuit breaker OPEN — failure threshold reached',
      )
    }
  }

  getStats(): CircuitStats {
    this.transition() // Check if we should transition before reporting
    return {
      state: this.state,
      failures: this.failures,
      successes: this.successes,
      lastFailure: this.lastFailureTime ? new Date(this.lastFailureTime).toISOString() : null,
      lastSuccess: this.lastSuccessTime ? new Date(this.lastSuccessTime).toISOString() : null,
      openedAt: this.openedAt ? new Date(this.openedAt).toISOString() : null,
    }
  }

  reset(): void {
    this.state = 'CLOSED'
    this.failures = 0
    this.successes = 0
    this.halfOpenProbes = 0
    this.halfOpenSuccesses = 0
    this.openedAt = null
  }
}

export class CircuitOpenError extends Error {
  constructor(public readonly key: string) {
    super(`Circuit breaker is OPEN for '${key}' — service unavailable`)
    this.name = 'CircuitOpenError'
  }
}

// ─── Global circuit breaker registry ─────────────────────────

const breakers = new Map<string, CircuitBreaker>()

/**
 * Get or create a circuit breaker for a given integration key.
 * Each integration gets its own circuit breaker instance.
 */
export function getCircuitBreaker(
  key: string,
  config?: Partial<CircuitBreakerConfig>,
): CircuitBreaker {
  let breaker = breakers.get(key)
  if (!breaker) {
    breaker = new CircuitBreaker(config)
    breakers.set(key, breaker)
  }
  return breaker
}

/**
 * Get stats for all circuit breakers.
 */
export function getAllCircuitBreakerStats(): Record<string, CircuitStats> {
 const stats: Record<string, CircuitStats> = {}
 for (const [key, breaker] of breakers) {
    stats[key] = breaker.getStats()
  }
  return stats
}
