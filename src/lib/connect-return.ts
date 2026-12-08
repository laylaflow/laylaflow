/**
 * Remembers which step a person was connecting an app for, across the round
 * trip to the provider's sign-in page, so the canvas can reopen on the same
 * workflow and attach the new connection to that step.
 *
 * Stored in sessionStorage (this tab only) and expires after 15 minutes. Every
 * read is guarded: storage can be blocked or hold something unexpected.
 */
export interface PendingConnect {
  workflowId: string
  nodeId: string
  projectId: string
  integrationKey: string
  savedAt: number
}

export const PENDING_CONNECT_KEY = 'laylaflow:pending-connect'
const MAX_AGE_MS = 15 * 60 * 1000

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

function defaultStorage(): StorageLike | null {
  try { return typeof window === 'undefined' ? null : window.sessionStorage } catch { return null }
}

export function savePendingConnect(input: Omit<PendingConnect, 'savedAt'>, storage: StorageLike | null = defaultStorage(), now = Date.now()): boolean {
  if (!storage) return false
  try { storage.setItem(PENDING_CONNECT_KEY, JSON.stringify({ ...input, savedAt: now })); return true } catch { return false }
}

export function readPendingConnect(storage: StorageLike | null = defaultStorage(), now = Date.now()): PendingConnect | null {
  if (!storage) return null
  try {
    const raw = storage.getItem(PENDING_CONNECT_KEY)
    if (!raw) return null
    const value: unknown = JSON.parse(raw)
    if (!value || typeof value !== 'object') return null
    const v = value as Record<string, unknown>
    const strings = ['workflowId', 'nodeId', 'projectId', 'integrationKey'] as const
    if (!strings.every(k => typeof v[k] === 'string' && (v[k] as string).length > 0 && (v[k] as string).length <= 200)) return null
    if (typeof v.savedAt !== 'number' || now - v.savedAt > MAX_AGE_MS || v.savedAt > now + 60_000) return null
    return { workflowId: v.workflowId as string, nodeId: v.nodeId as string, projectId: v.projectId as string, integrationKey: v.integrationKey as string, savedAt: v.savedAt }
  } catch { return null }
}

export function clearPendingConnect(storage: StorageLike | null = defaultStorage()): void {
  try { storage?.removeItem(PENDING_CONNECT_KEY) } catch { /* nothing to clear */ }
}

/** The valid connections a project already has for an app. */
export function validCredentialsFor<T extends { projectId: string; integrationId: string; isValid: boolean }>(credentials: T[], projectId: string | null, integrationKey: string): T[] {
  return credentials.filter(c => c.projectId === projectId && c.isValid && c.integrationId.toLowerCase() === integrationKey.toLowerCase())
}
