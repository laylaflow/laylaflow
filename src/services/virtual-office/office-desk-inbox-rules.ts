// ===== Virtual Office — a desk's inbox (pure, client-safe) =====
//
// An owner or admin leaves a short note for a desk. The AI Employee seated there reads its unread notes at the
// start of its next step. Notes are shown to the model as untrusted text, never as instructions to obey blindly.

/** The longest note, in characters. The model is shown exactly this much, so what is sent is what is read. */
export const MAX_DESK_MESSAGE_CHARS = 600
/** A desk holds at most this many unread notes; more are refused until the desk has read some. */
export const MAX_UNREAD_PER_DESK = 20
/** How many unread notes one step reads. Older notes go first; the rest wait for the next step. */
export const MAX_MESSAGES_PER_STEP = 10

export const DESK_CODE_PATTERN = /^DESK-[0-9]{2,4}$/

export type DeskMessageCheck = { ok: true; body: string } | { ok: false; message: string }

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g

/** Trim a note and refuse an empty or too long one. Control characters are dropped; line breaks are kept. */
export function checkDeskMessageBody(raw: unknown): DeskMessageCheck {
  if (typeof raw !== 'string') return { ok: false, message: 'Write the note as text.' }
  const body = raw.replace(CONTROL_CHARS, '').trim()
  if (body.length === 0) return { ok: false, message: 'The note is empty.' }
  if (body.length > MAX_DESK_MESSAGE_CHARS) return { ok: false, message: `Keep the note under ${MAX_DESK_MESSAGE_CHARS} characters.` }
  return { ok: true, body }
}

/** Only owners and admins can leave a note for a desk. */
export function canMessageDesks(role: string | undefined): boolean {
  return role === 'owner' || role === 'admin'
}

export interface DeskMessage {
  id: string
  toDeskCode: string
  fromUserId: string | null
  body: string
  read: boolean
  readByRunId: string | null
  createdAt: string
}
