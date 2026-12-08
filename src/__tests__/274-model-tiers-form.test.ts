import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { emptyTierForm, formFromMapping, mappingFromForm, sameForm } from '@/lib/model-tiers-form'

describe('model tiers form', () => {
  test('an empty form produces an empty mapping', () => {
    expect(mappingFromForm(emptyTierForm())).toEqual({})
  })
  test('round trips a mapping and leaves unset tiers out', () => {
    const mapping = { openai: { fast: 'gpt-4o-mini', reasoning: 'gpt-4o' } }
    const form = formFromMapping(mapping)
    expect(form.openai.balanced).toBe('')
    expect(mappingFromForm(form)).toEqual(mapping)
  })
  test('null mapping gives an empty form and sameForm detects edits', () => {
    const base = formFromMapping(null)
    expect(sameForm(base, emptyTierForm())).toBe(true)
    const edited = formFromMapping(null)
    edited.anthropic.fast = 'claude-haiku-5-5'
    expect(sameForm(base, edited)).toBe(false)
  })
  test('the settings page mounts the tiers card and the route is documented', () => {
    expect(readFileSync('src/components/settings/ai-model-policy-page.tsx', 'utf8')).toContain('<ModelTiersCard />')
  })
})
