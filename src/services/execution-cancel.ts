// Credential cache per execution to avoid re-decrypting the same credential
export const executionCredentialCache = new Map<string, Map<string, Record<string, unknown>>>()
export const executionAbortControllers = new Map<string, AbortController>()

export function clearExecutionCredentialCache(executionId: string) {
  executionCredentialCache.delete(executionId)
}

export function requestExecutionAbort(executionId: string): void {
  executionAbortControllers.get(executionId)?.abort()
}
