/**
 * Operation-key prefixes that mutate provider state. Canonical list, kept in a
 * dependency-free module so both the integration_action executor and the
 * side-effect classifier can import it without an import cycle.
 */
export const WRITE_PREFIXES: readonly string[] = [
  'create_', 'update_', 'delete_', 'send_', 'post_', 'add_',
  'complete_', 'upload_', 'charge_', 'refund_', 'pay_', 'transfer_',
] as const

export function isWriteOperationKey(operationKey: string): boolean {
  return WRITE_PREFIXES.some(prefix => operationKey.startsWith(prefix))
}
