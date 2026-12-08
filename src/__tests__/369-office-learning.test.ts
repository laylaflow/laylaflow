import { describe, expect, it } from 'bun:test'
import { readFileSync } from 'node:fs'
import { lessonNote, lessonNotice, LESSON_NOTE_PREFIX, MAX_LESSON_CHARS, parseLesson } from '@/services/virtual-office/office-learning-rules'

const read = (path: string) => readFileSync(path, 'utf8')

describe('what a reviewer asks desks to remember', () => {
  it('treats nothing as no lesson and cleans what is there', () => {
    expect(parseLesson(undefined)).toEqual({ ok: true, lesson: null })
    expect(parseLesson('   ')).toEqual({ ok: true, lesson: null })
    expect(parseLesson('  Quote in naira\u0000 ')).toEqual({ ok: true, lesson: 'Quote in naira' })
  })
  it('refuses a note that is too long or not text instead of cutting it off', () => {
    expect(parseLesson('x'.repeat(MAX_LESSON_CHARS + 1)).ok).toBe(false)
    expect(parseLesson(5).ok).toBe(false)
  })
  it('stores the reviewer words as guidance and tells the reviewer what happened', () => {
    expect(lessonNote('Quote in naira')).toBe(`${LESSON_NOTE_PREFIX}Quote in naira`)
    expect(lessonNotice('saved')).toContain('approves it')
    expect(lessonNotice('memory_off')).toContain('memory is off')
    expect(lessonNotice('not_saved')).toContain('decision went through')
    expect(lessonNotice('none')).toBeNull()
    expect(lessonNotice(undefined)).toBeNull()
  })
})

describe('a lesson never skips review and never changes a decision', () => {
  const service = read('src/services/virtual-office/office-learning.ts')
  const route = read('src/app/api/v1/virtual-office/approvals/[runId]/route.ts')
  it('is saved as a pending agent suggestion, only when agent memory is on', () => {
    expect(service).toContain("source: 'agent'")
    expect(service).toContain("scope: { kind: 'org' }")
    expect(service).toContain('memoryEnabled')
    expect(service).not.toContain("source: 'user'")
  })
  it('swallows its own failures so the decision stands', () => {
    expect(service).toContain("return 'not_saved'")
    expect(service).toContain('catch (error)')
  })
  it('is read only after the decision succeeds, and a plain approval teaches nothing', () => {
    expect(route).toContain("decision === 'approve' ? null : parsedLesson.lesson")
    expect(route.indexOf('resumeOfficeGraphRun(ctx.orgId')).toBeLessThan(route.indexOf('saveReviewerLesson('))
    expect(route.indexOf('decideApproval(ctx.orgId')).toBeLessThan(route.lastIndexOf('saveReviewerLesson('))
  })
  it('has a box for it when editing and when rejecting', () => {
    const tile = read('src/components/office/floor/desk-tile.tsx')
    expect(tile).toContain("onDecide(editDialogFor.id, 'edit_approve', editedSummary, lesson)")
    expect(tile).toContain("onDecide(rejectFor.id, 'reject', undefined, lesson)")
    expect(tile).toContain('What should desks remember from this? (optional)')
  })
})
