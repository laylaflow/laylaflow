import { describe, it, expect } from 'bun:test'
import { resolveWorkflowTemplates } from '@/services/workflow-template'

const context = {
  triggerData: { name: '  Ada Lovelace  ', ref: 'ABC-123', date: '2026-12-13T00:00:00Z' },
  nodes: {
    items: { amounts: [10, 20, 30], names: ['x', 'y'] },
    'my-step': { total: 4 },
  },
}

const r = (text: string): unknown => resolveWorkflowTemplates<unknown>(text, context)

describe('workflow expression functions', () => {
  it('keeps plain path lookups unchanged', () => {
    expect(r('{{trigger.name}}')).toBe('  Ada Lovelace  ')
    expect(r('Hi {{ trigger.name }}!')).toBe('Hi   Ada Lovelace  !')
    expect(r('{{nodes.my-step.total}}')).toBe(4)
  })

  it('runs string functions', () => {
    expect(r('{{lower(trim(trigger.name))}}')).toBe('ada lovelace')
    expect(r('{{upper(trigger.ref)}}')).toBe('ABC-123')
    expect(r('{{replace(trigger.ref, "-", "_")}}')).toBe('ABC_123')
    expect(r('{{substring(trigger.ref, 0, 3)}}')).toBe('ABC')
    expect(r('{{concat("a", "-", "b")}}')).toBe('a-b')
    expect(r('{{join(split("a,b,c", ","), " | ")}}')).toBe('a | b | c')
  })

  it('runs math functions and nested arithmetic', () => {
    expect(r('{{round(sum(nodes.items.amounts) * 1.075, 2)}}')).toBe(64.5)
    expect(r('{{round(10 / 3, 2)}}')).toBe(3.33)
    expect(r('{{floor(2.7)}} {{ceil(2.1)}} {{abs(0 - 5)}}')).toBe('2 3 5')
    expect(r('{{min(4, 9, 2)}} {{max(4, 9, 2)}}')).toBe('2 9')
  })

  it('runs add, subtract, multiply and divide', () => {
    expect(r('{{add(2, 3)}} {{subtract(10, 4)}} {{multiply(3, 4)}} {{divide(9, 3)}}')).toBe('5 6 12 3')
    expect(r('{{divide(1, 0)}}')).toBe('')
  })

  it('runs date functions in UTC', () => {
    expect(r('{{formatDate(addDays(trigger.date, 2), "YYYY-MM-DD")}}')).toBe('2026-12-15')
    expect(r('{{diffDays("2026-12-20", trigger.date)}}')).toBe(7)
  })

  it('runs logic and list functions', () => {
    expect(r('{{if(length(nodes.items.amounts) - 3, "many", "few")}}')).toBe('few')
    expect(r('{{if(1, "yes", "no")}}')).toBe('yes')
    expect(r('{{coalesce(trigger.missing, "fallback")}}')).toBe('fallback')
    expect(r('{{length(nodes.items.names)}}')).toBe(2)
    expect(r('{{first(nodes.items.amounts)}}')).toBe(10)
    expect(r('{{last(nodes.items.amounts)}}')).toBe(30)
  })

  it('resolves a failed expression to nothing instead of throwing', () => {
    expect(r('{{nosuchfn(trigger.name)}}')).toBe('')
    expect(r('{{1 / 0}}')).toBe('')
    expect(r('{{formatDate("not a date", "YYYY")}}')).toBe('')
    expect(r('{{round(1, 2}}')).toBe('')
  })
})
