// Answers the external-write ledger RPCs for tests that drive real provider writes.
// A claim succeeds (the write is new) and a finish is acknowledged. Other RPCs are
// left to the caller. Pass it as the `rpc` option of createFakeDb.
export function externalWriteRpc(name: string): { data: unknown; error: null } | undefined {
  if (name === 'claim_external_write') return { data: { state: 'claimed', claim_token: '00000000-0000-4000-8000-000000000001' }, error: null }
  if (name === 'finish_external_write') return { data: null, error: null }
  return undefined
}

// An in-process ledger for node-step tests that inject `ledger` into their deps. Every claim
// is new and every finish is acknowledged. The ledger's own state machine is tested in 195.
export const claimingLedger = {
  claim: (async () => ({ state: 'claimed', claimToken: '00000000-0000-4000-8000-000000000001' })) as never,
  finish: (async () => undefined) as never,
}
