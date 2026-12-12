import { supabaseAdmin } from '@/lib/db'
import logger from '@/lib/logger'

export type MessagingSendClaim =
  | { status: 'claimed' }
  | { status: 'duplicate' }
  | { status: 'unavailable' }

/**
 * Reserve one logical messaging send before the provider call. Fails closed:
 * if the reservation cannot be verified, the send is not attempted.
 */
export async function claimMessagingSend(input: {
  actionKey: string
  provider: string
  executionId: string
  nodeId: string
}): Promise<MessagingSendClaim> {
  const { data, error } = await supabaseAdmin.rpc('claim_messaging_send', {
    p_action_key: input.actionKey,
    p_provider: input.provider,
    p_execution_id: input.executionId,
    p_node_id: input.nodeId,
  })
  if (error) {
    logger.warn({ provider: input.provider, executionId: input.executionId, nodeId: input.nodeId, error: error.message }, 'Messaging duplicate guard could not claim the send')
    return { status: 'unavailable' }
  }
  if (typeof data !== 'boolean') {
    logger.warn({ provider: input.provider, executionId: input.executionId }, 'Messaging duplicate guard returned an invalid claim result')
    return { status: 'unavailable' }
  }
  return data ? { status: 'claimed' } : { status: 'duplicate' }
}

/**
 * Release a claim only after the provider proved it refused the request.
 * A failed release leaves the claim in place, which blocks a retry: the safe side.
 */
export async function releaseMessagingSend(actionKey: string, provider: string): Promise<void> {
  const { error } = await supabaseAdmin.rpc('release_messaging_send', { p_action_key: actionKey })
  if (error) logger.warn({ provider, error: error.message }, 'Messaging send claim could not be released; a retry will be refused until it is reconciled')
}

export const SEND_ALREADY_ATTEMPTED_MESSAGE = 'This send was already attempted in this run and may have been delivered. Reconcile with the provider before retrying.'
export const SEND_GUARD_UNAVAILABLE_MESSAGE = 'The duplicate guard could not verify this send, so it was not attempted.'
