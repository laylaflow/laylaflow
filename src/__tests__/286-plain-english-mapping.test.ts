import { describe, expect, test } from 'bun:test'
import { MAPPING_GENERATION_INSTRUCTIONS } from '@/services/workflow-generation-prompt'
import { mapperExecutor } from '@/services/node-executors/logic'

const node = (data: Record<string, unknown>) => ({
  id: 'clean-caption',
  type: 'mapper',
  position: { x: 0, y: 0 },
  data,
})

describe('plain-English workflow mappings', () => {
  test('generation instructions produce hidden safe mappings and parallel branches', () => {
    expect(MAPPING_GENERATION_INSTRUCTIONS).toContain('safe-evaluator expression')
    expect(MAPPING_GENERATION_INSTRUCTIONS).toContain('requiredFields')
    expect(MAPPING_GENERATION_INSTRUCTIONS).toContain('human-readable')
    expect(MAPPING_GENERATION_INSTRUCTIONS).toContain('simultaneous multi-platform fan-out')
    expect(MAPPING_GENERATION_INSTRUCTIONS).toContain('do not generate eval')
  })

  test('mapper trims caption text and removes empty hashtag entries using safe expressions', async () => {
    const result = await mapperExecutor.execute({
      node: node({
        label: 'Clean Caption Text',
        input: "({ caption: String(input.sheets.row.caption ?? '').trim(), hashtags: String(input.sheets.row.hashtags ?? '').split(',').map(tag => tag.trim()).filter(tag => tag.length > 0) })",
        mapping: { caption: 'caption', hashtags: 'hashtags' },
        requiredFields: ['caption'],
        fieldLabels: { caption: 'Caption' },
      }) as never,
      context: { sheets: { row: { caption: '  Hello world  ', hashtags: '#one, , #two, ' } } },
    })
    expect(result.output?.result).toEqual({ caption: 'Hello world', hashtags: ['#one', '#two'] })
    expect(result.error).toBeUndefined()
  })

  test('required empty source cells return a plain-English mapping hint', async () => {
    const result = await mapperExecutor.execute({
      node: node({
        label: 'Clean Caption Text',
        input: "({ caption: String(input.sheets.row.caption ?? '').trim() })",
        mapping: { caption: 'caption' },
        requiredFields: ['caption'],
        fieldLabels: { caption: 'Caption' },
      }) as never,
      context: { sheets: { row: { caption: '   ' } } },
    })
    expect(result.error?.code).toBe('MAPPING_REQUIRED_FIELD_EMPTY')
    expect(result.error?.message).toBe('Expected text for Caption, but received an empty cell. Check the upstream field or mapping.')
  })

  test('invalid mapping JSON returns a friendly hint rather than parser details', async () => {
    const result = await mapperExecutor.execute({
      node: node({ label: 'Clean Caption Text', mapping: '{not-json' }) as never,
      context: {},
    })
    expect(result.error?.message).toContain('This mapping is not valid')
    expect(result.error?.message).not.toContain('Unexpected token')
  })
})
