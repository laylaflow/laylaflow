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

/** At most this many notes leave one desk in one step. */
export const MAX_NOTES_PER_STEP = 3

export interface ExtractedDeskNote { toDeskCode: string; body: string }

const NOTE_BLOCK = /\[\[note to (DESK-[0-9]{2,4})\]\]([\s\S]*?)\[\[\/note\]\]/gi

/**
 * A desk may end its answer with note blocks for other desks: [[note to DESK-02]] text [[/note]].
 * The blocks are taken out of the answer, so the next desk and the approval screen never see them as part of it.
 * Only the first MAX_NOTES_PER_STEP valid blocks count; an empty or too long block is dropped.
 * Whether the target desk may really be written to is checked by the caller against the desk's connections.
 */
export function extractDeskNotes(response: string): { answer: string; notes: ExtractedDeskNote[]; dropped: number } {
  const notes: ExtractedDeskNote[] = []
  let dropped = 0
  const answer = response.replace(NOTE_BLOCK, (_block, code: string, raw: string) => {
    const checked = checkDeskMessageBody(raw)
    if (checked.ok && notes.length < MAX_NOTES_PER_STEP) notes.push({ toDeskCode: code.toUpperCase(), body: checked.body })
    else dropped += 1
    return ''
  }).replace(/\n{3,}/g, '\n\n').trim()
  return { answer, notes, dropped }
}

export interface DeskMessage {
  id: string
  toDeskCode: string
  /** Set when an owner or admin wrote the note. */
  fromUserId: string | null
  /** Set when another desk wrote it along a connection. */
  fromDeskCode: string | null
  body: string
  read: boolean
  readByRunId: string | null
  createdAt: string
}
