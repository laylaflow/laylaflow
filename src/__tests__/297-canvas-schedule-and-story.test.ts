/**
 * Canvas top-bar schedule chip + last-run story line.
 *
 * The chip states how a workflow runs (Manual, humanized cron, off, invalid)
 * and hands editing to the existing schedule-step editor — it never builds a
 * second cron editor. The story line tells what the most recent run did using
 * only data the store can prove (per-node outcomes and duration), and clicking
 * it selects that run, lighting the spines and badges already on the canvas.
 */
import { describe, it, expect } from 'bun:test'
import { readFileSync } from 'node:fs'
import { describeScheduleCron } from '@/components/canvas/schedule-chip'
import { formatRunDuration, runStoryCounts } from '@/components/canvas/last-run-story'

describe('describeScheduleCron', () => {
  it('covers the everyday schedules without inventing wording', () => {
    expect(describeScheduleCron('* * * * *')).toBe('Every minute')
    expect(describeScheduleCron('*/15 * * * *')).toBe('Every 15 min')
    expect(describeScheduleCron('0 * * * *')).toBe('Hourly')
    expect(describeScheduleCron('30 * * * *')).toBe('Hourly at :30')
    expect(describeScheduleCron('0 9 * * *')).toBe('Daily at 09:00')
    expect(describeScheduleCron('15 8 * * 1-5')).toBe('Weekdays at 08:15')
  })

  it('falls back to the raw expression it cannot prove', () => {
    // A specific weekday list and malformed input both stay as written.
    expect(describeScheduleCron('0 9 * * 2,4')).toBe('0 9 * * 2,4')
    expect(describeScheduleCron('not a cron')).toBe('not a cron')
    expect(describeScheduleCron('*/15 * * *')).toBe('*/15 * * *')
  })
})

describe('last-run story', () => {
  const entry = (status: string, nodeId = 'n1') => ({
    id: `ne-${nodeId}-${status}`, executionId: 'e1', nodeId, nodeType: 'action',
    integrationId: null, status, input: {}, output: {}, error: null,
    startedAt: null, finishedAt: null, durationMs: null, retryCount: 0, maxRetries: 0,
  }) as never as import('@/lib/types').NodeExecution

  it('counts outcomes in reading order and omits empty ones', () => {
    const counts = runStoryCounts([entry('success'), entry('success'), entry('waiting'), entry('error')])
    expect(counts).toEqual([
      { label: 'ok', count: 2 },
      { label: 'waiting', count: 1 },
      { label: 'failed', count: 1 },
    ])
  })

  it('reports in-flight steps as running', () => {
    const counts = runStoryCounts([entry('success'), entry('running'), entry('pending')])
    expect(counts).toEqual([
      { label: 'ok', count: 1 },
      { label: 'running', count: 2 },
    ])
  })

  it('formats durations without inventing precision', () => {
    expect(formatRunDuration(null)).toBe('')
    expect(formatRunDuration(250)).toBe('<1s')
    expect(formatRunDuration(42_000)).toBe('42s')
    expect(formatRunDuration(90_000)).toBe('1m 30s')
    expect(formatRunDuration(120_000)).toBe('2m')
  })
})

describe('canvas wiring', () => {
  const editor = readFileSync('src/components/canvas/canvas-editor.tsx', 'utf8')

  it('mounts the schedule chip in the top bar and the story on the canvas', () => {
    expect(editor).toContain('<ScheduleChip />')
    expect(editor).toContain('<LastRunStory />')
  })
})

describe('schedule chip editing path', () => {
  const chip = readFileSync('src/components/canvas/schedule-chip.tsx', 'utf8')

  it('hands editing to the existing schedule step editor, not a second cron editor', () => {
    expect(chip).toContain('setSelectedNode(scheduleNode.id)')
    expect(chip).toContain('expand(scheduleNode.id)')
    expect(chip).not.toContain('onChange')
  })

  it('states the four truths: manual, off, invalid, or the schedule itself', () => {
    expect(chip).toContain('Manual')
    expect(chip).toContain('Schedule off')
    expect(chip).toContain('Invalid schedule')
    expect(chip).toContain('describeScheduleCron(cron)')
  })
})

describe('story selection path', () => {
  const story = readFileSync('src/components/canvas/last-run-story.tsx', 'utf8')

  it('clicking the line selects the run, reusing the existing selection path', () => {
    expect(story).toContain('selectExecution(latest.id)')
    expect(story).toContain('fetchNodeExecutions(latest.id)')
  })

  it('renders nothing when no run exists', () => {
    expect(story).toContain('if (!latest) return null')
  })
})
