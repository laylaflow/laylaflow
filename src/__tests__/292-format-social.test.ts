import { describe, expect, test } from 'bun:test'
import {
  SOCIAL_FORMAT_SCHEMA,
  aspectRatioConflicts,
  countSocialHashtags,
  parseMediaAspectRatio,
  readSocialPlatforms,
  truncateLinkedInPost,
  truncateXPost,
} from '@/services/node-executors/format-social'
import { getNodeTypeConfig } from '@/lib/node-config'
import { get as getNodeExecutor } from '@/services/node-executor-registry'
import { estimateWorkflowAiNodeTokenEstimate } from '@/services/ai-budget'
import { classifyNodeSideEffect } from '@/services/workflow-side-effects'

describe('Format for Social node', () => {
  test('uses a strict schema with every platform variant required', () => {
    expect(SOCIAL_FORMAT_SCHEMA.additionalProperties).toBe(false)
    expect(SOCIAL_FORMAT_SCHEMA.required).toEqual(['x_post', 'linkedin_post', 'instagram_caption', 'aspect_ratio_warning'])
  })

  test('hard-caps X output and enforces the 270-character target', () => {
    const overApiLimit = truncateXPost('a'.repeat(300))
    expect(overApiLimit.text.length).toBe(270)
    expect(overApiLimit.text.endsWith('...')).toBe(true)
    expect(overApiLimit.hardCapped).toBe(true)
    expect(overApiLimit.targetCapped).toBe(true)

    const targetOnly = truncateXPost('a'.repeat(271))
    expect(targetOnly.text.length).toBe(270)
    expect(targetOnly.hardCapped).toBe(false)
    expect(targetOnly.targetCapped).toBe(true)
  })

  test('truncates LinkedIn overflow deterministically and counts Unicode hashtags', () => {
    const result = truncateLinkedInPost('a'.repeat(1205))
    expect(result.text.length).toBe(1200)
    expect(result.truncated).toBe(true)
    expect(countSocialHashtags('hello #LaylaFlow #AI #Automation')).toBe(3)
    expect(countSocialHashtags('مرحبا #ليلى')).toBe(1)
  })

  test('parses aspect ratios and flags platform conflicts', () => {
    expect(parseMediaAspectRatio('16:9')).toBeCloseTo(16 / 9)
    expect(parseMediaAspectRatio({ width: 1080, height: 1920 })).toBeCloseTo(9 / 16)
    expect(aspectRatioConflicts('instagram', 9 / 16)).toBe(false)
    expect(aspectRatioConflicts('linkedin', 16 / 9)).toBe(false)
    expect(aspectRatioConflicts('x', 4)).toBe(true)
    expect(aspectRatioConflicts('instagram', 2.2)).toBe(true)
  })

  test('defaults to all platforms and respects explicit platform selection', () => {
    expect(readSocialPlatforms(undefined)).toEqual(['x', 'linkedin', 'instagram'])
    expect(readSocialPlatforms(['x', 'instagram'])).toEqual(['x', 'instagram'])
    expect(readSocialPlatforms([])).toEqual([])
  })

  test('is registered in the canvas catalog, executor registry, and AI budget', () => {
    const config = getNodeTypeConfig('format_social')
    expect(config?.label).toBe('Format for Social')
    expect(getNodeExecutor('format_social')?.type).toBe('format_social')
    expect(estimateWorkflowAiNodeTokenEstimate('format_social', { input: 'draft', maxTokens: 2048 }, {})?.maxOutputTokens ?? 0).toBeGreaterThan(0)
    const sideEffect = classifyNodeSideEffect({ id: 'format-1', type: 'format_social', data: { input: 'draft' } })
    expect(sideEffect.effect).toBe('external_transfer')
    expect(sideEffect.requiresApproval).toBe(false)
  })
})
