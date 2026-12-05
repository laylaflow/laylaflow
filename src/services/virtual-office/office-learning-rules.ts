// ===== Virtual Office — learning from a reviewer's correction (pure, client-safe) =====
// When a person rejects or edits a desk's work they can say what desks should remember. Their own words become a note
// that waits for an owner or admin before any desk can use it.

export const MAX_LESSON_CHARS = 500
export const LESSON_NOTE_PREFIX = 'Reviewer guidance: '
export const LESSON_RETENTION_DAYS = 365

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g

export type LessonInput = { ok: true; lesson: string | null } | { ok: false; message: string }

/** The optional lesson from a request. Empty means none; too long or not text is refused so nothing is cut off silently. */
export function parseLesson(raw: unknown): LessonInput {
  if (raw === undefined || raw === null) return { ok: true, lesson: null }
  if (typeof raw !== 'string') return { ok: false, message: 'The note for desks to remember must be text.' }
  const lesson = raw.replace(CONTROL, '').replace(/\r\n?/g, '\n').trim()
  if (lesson.length > MAX_LESSON_CHARS) return { ok: false, message: `Keep the note for desks to remember under ${MAX_LESSON_CHARS} characters.` }
  return { ok: true, lesson: lesson || null }
}

export function lessonNote(lesson: string): string {
  return `${LESSON_NOTE_PREFIX}${lesson}`
}

export type LessonOutcome = 'none' | 'saved' | 'memory_off' | 'not_saved'

/** What to tell the reviewer, or null when there is nothing to say. */
export function lessonNotice(outcome: LessonOutcome | undefined): string | null {
  if (outcome === 'saved') return 'Saved for review. An owner or admin approves it under Memory before any desk uses it.'
  if (outcome === 'memory_off') return 'Your note was not saved because agent memory is off for this organization. Turn it on in settings first.'
  if (outcome === 'not_saved') return 'The decision went through, but your note could not be saved. Try adding it again from the Memory page.'
  return null
}
