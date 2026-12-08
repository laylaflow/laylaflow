import { safeFetch } from '@/lib/safe-fetch'
import logger from '@/lib/logger'
import { EMAIL_ATTACHMENT_LIMITS, parseAttachmentList } from './inbound-email'
import { putFile, type FileRef } from './workflow-files'

export interface SavedAttachment { filename: string; contentType: string; size: number; file: FileRef }

/** List a received email's attachments with Resend (links last one hour), so they can be saved right away. */
export async function listReceivedAttachments(emailId: string, apiKey: string): Promise<ReturnType<typeof parseAttachmentList>> {
  const response = await fetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}/attachments`, {
    headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) throw new Error(`Resend returned ${response.status}`)
  return parseAttachmentList(await response.json())
}

/**
 * Save attachments as workflow files for one organization. A file that cannot be fetched or saved is
 * skipped, never fatal: the email still starts the workflow, with the file left out.
 */
export async function saveAttachmentsAsFiles(input: {
  orgId: string; projectId: string; candidates: Awaited<ReturnType<typeof listReceivedAttachments>>['keep']
}): Promise<SavedAttachment[]> {
  const saved: SavedAttachment[] = []
  for (const item of input.candidates) {
    try {
      const response = await safeFetch(item.downloadUrl, { method: 'GET', signal: AbortSignal.timeout(30_000) })
      if (!response.ok) continue
      const bytes = new Uint8Array(await response.arrayBuffer())
      if (bytes.byteLength === 0 || bytes.byteLength > EMAIL_ATTACHMENT_LIMITS.maxBytes) continue
      const file = await putFile({ orgId: input.orgId, projectId: input.projectId, name: item.filename, mimeType: item.contentType, bytes })
      saved.push({ filename: item.filename, contentType: file.mimeType, size: file.size, file })
    } catch (error) {
      logger.warn({ error: error instanceof Error ? error.message : String(error) }, 'Skipped an email attachment that could not be saved')
    }
  }
  return saved
}
