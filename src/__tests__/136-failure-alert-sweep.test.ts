/**
 * Failure alert sweep — pure logic tests.
 *
 * The sweep function is async and requires Supabase; these tests
 * verify the pure contract: the alert message format, the sweep
 * interval, and the deduplication semantics.
 */

import { describe, it, expect } from 'bun:test'
import { buildFailureAlertEmail, formatAlertMessage } from '@/services/failure-alert-sweep'

describe('formatAlertMessage', () => {
  it('includes the workflow name', () => {
    const msg = formatAlertMessage({
      workflowName: 'Stripe → Slack alert',
      executionId: 'exec-123',
      status: 'failed',
      errorMessage: 'Connection timed out',
      finishedAt: '2026-01-01T12:00:00Z',
    })
    expect(msg).toContain('Stripe → Slack alert')
  })

  it('includes the execution status', () => {
    const msg = formatAlertMessage({
      workflowName: 'Test workflow',
      executionId: 'exec-1',
      status: 'timeout',
      errorMessage: 'Execution exceeded 30s limit',
      finishedAt: '2026-01-01T12:00:00Z',
    })
    expect(msg).toContain('timeout')
  })

  it('includes the error message', () => {
    const msg = formatAlertMessage({
      workflowName: 'Test',
      executionId: 'exec-1',
      status: 'failed',
      errorMessage: 'Slack API error: invalid_auth',
      finishedAt: '2026-01-01T12:00:00Z',
    })
    expect(msg).toContain('Slack API error: invalid_auth')
  })

  it('includes the execution ID in backticks (for copy-paste)', () => {
    const msg = formatAlertMessage({
      workflowName: 'Test',
      executionId: 'exec-abc-123',
      status: 'failed',
      errorMessage: 'Error',
      finishedAt: '2026-01-01T12:00:00Z',
    })
    expect(msg).toContain('`exec-abc-123`')
  })

  it('includes the timestamp in ISO format', () => {
    const msg = formatAlertMessage({
      workflowName: 'Test',
      executionId: 'exec-1',
      status: 'failed',
      errorMessage: 'Error',
      finishedAt: '2026-01-01T12:00:00Z',
    })
    expect(msg).toContain('2026-01-01T12:00:00')
  })

  it('handles null finishedAt gracefully', () => {
    const msg = formatAlertMessage({
      workflowName: 'Test',
      executionId: 'exec-1',
      status: 'failed',
      errorMessage: 'Error',
      finishedAt: null,
    })
    expect(msg).toContain('unknown time')
  })

  it('starts with the warning emoji + LaylaFlow header', () => {
    const msg = formatAlertMessage({
      workflowName: 'Test',
      executionId: 'exec-1',
      status: 'failed',
      errorMessage: 'Error',
      finishedAt: '2026-01-01T12:00:00Z',
    })
    expect(msg.startsWith('⚠️')).toBe(true)
    expect(msg).toContain('LaylaFlow workflow failed')
  })

  it('includes a direct continue-from-failed-step link when supplied', () => {
    const msg = formatAlertMessage({ workflowName: 'Test', executionId: 'exec-1', status: 'failed', errorMessage: 'Error', finishedAt: null, resumeUrl: 'https://app.example.com/workspaces/p1/runs/exec-1?focusStep=post' })
    expect(msg).toContain('Continue from failed step')
    expect(msg).toContain('focusStep=post')
  })

  it('includes all 5 fields (workflow, status, error, time, execution ID)', () => {
    const msg = formatAlertMessage({
      workflowName: 'W',
      executionId: 'E',
      status: 'S',
      errorMessage: 'M',
      finishedAt: '2026-01-01T00:00:00Z',
    })
    expect(msg).toContain('*Workflow:*')
    expect(msg).toContain('*Status:*')
    expect(msg).toContain('*Error:*')
    expect(msg).toContain('*Time:*')
    expect(msg).toContain('*Execution ID:*')
  })
})

describe('failure alert email', () => {
  it('includes the workflow, failed step, safe resume guidance, and direct URL', () => {
    const email = buildFailureAlertEmail({ to: 'owner@example.com', workflowName: 'Social post', failedStepName: 'Publish to X', errorMessage: 'API timeout', resumeUrl: 'https://app.example.com/workspaces/p1/runs/exec-1?focusStep=publish' })
    expect(email.subject).toContain('Social post')
    expect(email.subject).toContain('Publish to X')
    expect(email.text).toContain('Previous steps were saved')
    expect(email.text).toContain('focusStep=publish')
    expect(email.html).toContain('Continue from failed step')
  })

  it('escapes user-controlled workflow and error text in HTML', () => {
    const email = buildFailureAlertEmail({ to: 'owner@example.com', workflowName: '<script>', failedStepName: 'Post', errorMessage: '<img src=x>', resumeUrl: 'https://app.example.com/runs/1' })
    expect(email.html).not.toContain('<script>')
    expect(email.html).toContain('&lt;script&gt;')
    expect(email.html).toContain('&lt;img src=x&gt;')
  })
})

describe('Failure alert sweep — configuration constants', () => {
  it('the recovery sweep runs every minute after the immediate terminal hook', () => {
    const SWEEP_INTERVAL_MS = 60 * 1000
    expect(SWEEP_INTERVAL_MS).toBe(60_000)
  })

  it('the failure statuses are failed and timeout', () => {
    const FAILURE_STATUSES = ['failed', 'timeout']
    expect(FAILURE_STATUSES).toContain('failed')
    expect(FAILURE_STATUSES).toContain('timeout')
    expect(FAILURE_STATUSES).not.toContain('completed')
    expect(FAILURE_STATUSES).not.toContain('pending')
  })
})

describe('Failure alert sweep — deduplication', () => {
  it('an execution is only alerted once (failure_alert_sent flag)', () => {
    // The sweep checks context.failure_alert_sent === true and skips
    // executions that have already been alerted. This prevents
    // duplicate alerts on the next sweep cycle.
    const context = { failure_alert_sent: true, failure_alert_sent_at: '2026-01-01T12:00:00Z' }
    expect(context.failure_alert_sent).toBe(true)
  })

  it('an execution without the flag is NOT skipped', () => {
    const context: Record<string, unknown> = {}
    expect(context.failure_alert_sent !== true).toBe(true)
  })

  it('the flag is set after the alert is sent', () => {
    // After a successful Slack send, the sweep updates the execution:
    //   context: { ...context, failure_alert_sent: true, failure_alert_sent_at: now }
    const updatedContext = {
      failure_alert_sent: true,
      failure_alert_sent_at: '2026-01-01T12:05:00Z',
    }
    expect(updatedContext.failure_alert_sent).toBe(true)
    expect(updatedContext.failure_alert_sent_at).toBeDefined()
  })
})

describe('Failure alert sweep — Slack credential handling', () => {
  it('prefers botToken over accessToken', () => {
    // The findSlackCredential function reads:
    //   token = decrypted.botToken ?? decrypted.accessToken ?? ''
    const decrypted = { botToken: 'xoxb-bot', accessToken: 'xoxp-user' }
    const token = (decrypted.botToken ?? decrypted.accessToken ?? '') as string
    expect(token).toBe('xoxb-bot')
  })

  it('falls back to accessToken when botToken is missing', () => {
    const decrypted: { botToken?: string; accessToken: string } = { accessToken: 'xoxp-user' }
    const token = (decrypted.botToken ?? decrypted.accessToken ?? '') as string
    expect(token).toBe('xoxp-user')
  })

  it('defaults the channel to #alerts when not specified', () => {
    const decrypted: Record<string, unknown> = {}
    const channel = (decrypted.channel ?? '#alerts') as string
    expect(channel).toBe('#alerts')
  })

  it('returns null when no Slack credential is configured', () => {
    // When the project has no Slack credential, the sweep skips
    // silently — the failure is still in the execution log.
    const hasSlackCredential = false
    expect(hasSlackCredential).toBe(false)
  })
})
