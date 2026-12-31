/**
 * Operation-key prefixes that mutate provider state. Canonical list, kept in a
 * dependency-free module so both the integration_action executor and the
 * side-effect classifier can import it without an import cycle.
 */
export const WRITE_PREFIXES: readonly string[] = [
  'create_', 'update_', 'delete_', 'send_', 'post_', 'add_',
  'complete_', 'upload_', 'publish', 'publish_', 'reply_', 'like_', 'unlike_', 'charge_', 'refund_', 'pay_', 'transfer_',
] as const

export function isWriteOperationKey(operationKey: string): boolean {
  return WRITE_PREFIXES.some(prefix => operationKey.startsWith(prefix))
}

/**
 * Operations that only read. Anything not clearly read-shaped (for example `publish_media`
 * or an unfamiliar operation) is NOT treated as a read, so a test run can
 * never publish or change data by accident.
 */
export const READ_PREFIXES: readonly string[] = ['get_', 'list_', 'search_', 'fetch_', 'find_', 'read_'] as const

export function isReadOperationKey(operationKey: string): boolean {
  return !isWriteOperationKey(operationKey) && READ_PREFIXES.some(prefix => operationKey.startsWith(prefix))
}
