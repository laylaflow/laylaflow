import logger from '@/lib/logger'
import { claimExternalWrite, externalWriteKey, finishExternalWrite } from '@/services/external-write-ledger'
import type { NodeExecutorInput, NodeExecutorOutput } from './types'

/** The part of a provider call result this guard reads. */
export interface ProviderWriteCall {
  error?: string
  code?: string
  retryable?: boolean
  data?: unknown
}

/** The ledger operations the guard uses. Production uses the real ledger; tests may inject their own. */
export interface GuardLedger {
  claim: typeof claimExternalWrite
  finish: typeof finishExternalWrite
}

const realLedger: GuardLedger = { claim: claimExternalWrite, finish: finishExternalWrite }

export interface GuardedProviderWrite {
  ledger?: GuardLedger
  input: NodeExecutorInput
  integration: string
  operation: string
  credentialId: string
  /** The exact payload sent to the provider. Its identity decides whether a repeat is the same write. */
  payload: unknown
  started: number
  /** Only writes are guarded. Reads pass straight through. */
  guarded: boolean
}

/**
 * Attempt-fenced wrapper for a provider write from a provider step (spreadsheet, GitHub, calendar, tickets). The database fence prevents stale workers from overwriting newer ledger attempts; it cannot cancel a provider request already dispatched.
 *
 * The claim is recorded before the call and the outcome after it, using the same ledger the
 * integration_action step uses. A repeat of the same write in the same run returns the recorded
 * result instead of sending again, and a claim whose outcome is unknown is refused, not retried.
 */
export async function runGuardedProviderWrite<R extends ProviderWriteCall>(
  options: GuardedProviderWrite,
  call: () => Promise<R>,
): Promise<{ refused: NodeExecutorOutput } | { result: R }> {
  const { input, integration, operation, credentialId, payload, started } = options
  const ledger = options.ledger ?? realLedger
  const executionId = input.executionId
  if (!options.guarded) return { result: await call() }
  if (!executionId) {
    return {
      refused: {
        output: {},
        error: {
          message: 'A workflow run ID is required before this provider write can be sent.',
          code: 'EXTERNAL_WRITE_EXECUTION_ID_REQUIRED',
          retryable: false,
        },
        durationMs: Date.now() - started,
      },
    }
  }

  if (!input.nodeExecutionId) {
    return { refused: { output: {}, error: { message: 'A node execution ID is required to reconcile this external write safely.', code: 'EXTERNAL_WRITE_NODE_EXECUTION_ID_REQUIRED', retryable: false }, durationMs: Date.now() - started } }
  }

  const loopIndex = typeof input.context.index === 'number' ? input.context.index : undefined
  const ref = {
    executionId,
    nodeId: input.node.id,
    nodeExecutionId: input.nodeExecutionId,
    writeKey: externalWriteKey({ integration, operation, credentialId, input: payload, loopIndex }),
  }

  let claim: Awaited<ReturnType<typeof claimExternalWrite>>
  try {
    claim = await ledger.claim({ ...ref, orgId: input.orgId, operation })
  } catch {
    return {
      refused: {
        output: {},
        error: { message: 'The write guard could not verify this change, so it was not sent.', code: 'EXTERNAL_WRITE_GUARD_UNAVAILABLE', retryable: false },
        durationMs: Date.now() - started,
      },
    }
  }

  if (claim.state === 'done') {
    logger.info({ executionId, nodeId: input.node.id, operation }, 'Provider write already sent for this run; returning the recorded result')
    const stored = claim.result ?? {}
    return { refused: { output: { ...stored, externalWrite: { alreadySent: true, resultStored: claim.result !== null } }, durationMs: Date.now() - started } }
  }
  if (claim.state === 'in_flight') {
    return {
      refused: {
        output: {},
        error: { message: 'An earlier attempt of this step started sending this change and never recorded an answer, so it may already have gone through. Check the provider, then run the step again only if the change is missing.', code: 'EXTERNAL_WRITE_OUTCOME_UNKNOWN', retryable: false },
        durationMs: Date.now() - started,
      },
    }
  }

  const attemptRef = { ...ref, claimToken: claim.claimToken }

  let result: R
  try {
    result = await call()
  } catch (error) {
    // Once the provider call has started, a thrown transport error is ambiguous:
    // the remote system may have committed the write before the connection failed.
    // Keep the ledger row in_flight so a replay cannot send the same mutation again.
    logger.error({
      executionId,
      nodeId: input.node.id,
      operation,
      errorName: error instanceof Error ? error.name : 'UnknownError',
    }, 'Provider write threw before a definitive outcome; preserving the in-flight guard')
    return {
      refused: {
        output: {},
        error: {
          message: 'The provider call failed before a definitive result was received. The change may already have been applied; check the target system before attempting it again.',
          code: 'EXTERNAL_WRITE_OUTCOME_UNKNOWN',
          retryable: false,
        },
        durationMs: Date.now() - started,
      },
    }
  }

  if (result.error) {
    // An outcome-unknown write may already have reached the provider. Leave the claim in_flight so a
    // replay is refused for reconciliation instead of being claimed again (a failed claim can be re-claimed).
    if (result.code !== 'PROVIDER_OUTCOME_UNKNOWN') {
      await ledger.finish(attemptRef, { status: 'failed', errorCode: result.code })
    }
    return { result }
  }
  const data = result.data && typeof result.data === 'object' && !Array.isArray(result.data)
    ? result.data as Record<string, unknown>
    : { value: result.data }
  await ledger.finish(attemptRef, { status: 'done', result: data })
  return { result }
}
