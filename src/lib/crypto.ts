import { createHash, timingSafeEqual } from 'node:crypto'

/**
 * Length-agnostic constant-time equality for secrets (AUDIT fix: the codebase
 * carried six hand-rolled variants — Buffer length pre-checks, a char-XOR
 * loop, one unguarded timingSafeEqual that could THROW on length mismatch —
 * all now funnel through this one helper).
 *
 * Both inputs are reduced to SHA-256 digests before timingSafeEqual, so the
 * comparison:
 * - never leaks length or matched-prefix timing (digests are fixed size);
 * - never throws on mismatched lengths (unlike raw timingSafeEqual);
 * - keeps its constant-time guarantee for the actual secret bytes.
 */
export function constantTimeEquals(a: string | Buffer, b: string | Buffer): boolean {
  const da = createHash('sha256').update(a).digest()
  const db = createHash('sha256').update(b).digest()
  return timingSafeEqual(da, db)
}
