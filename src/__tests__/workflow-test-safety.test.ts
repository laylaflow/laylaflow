import { describe, expect, it } from 'bun:test'
import { stepsBlockingTestRun } from '@/services/workflow-test-policy'
import { readFileSync } from 'node:fs'
import path from 'node:path'

const root = process.cwd()

describe('workflow test-run side-effect boundary', () => {
  it('blocks external writes and opaque workflow/service calls', () => {
    const blockers = stepsBlockingTestRun([
      { id: 'send', type: 'gmail_send', data: {} },
      { id: 'child', type: 'sub_workflow', data: {} },
      { id: 'custom', type: 'custom_connector_action', data: {} },
    ])
    expect(blockers.map(item => item.nodeId)).toEqual(['send', 'child', 'custom'])
  })
  it('blocks arbitrary HTTP requests, Python and file downloads', () => {
    const blockers = stepsBlockingTestRun([
      { id: 'http', type: 'http_request', data: { method: 'GET' } },
      { id: 'python', type: 'python', data: {} },
      { id: 'download', type: 'file', data: { operation: 'download' } },
    ])
    expect(blockers.map(item => item.nodeId)).toEqual(['http', 'python', 'download'])
  })
  it('applies the shared policy before a REST test execution is queued', () => {
    const source = readFileSync(path.join(root, 'src/app/api/v1/workflows/[id]/tests/route.ts'), 'utf8')
    expect(source).toContain('stepsBlockingTestRun(nodes)')
    expect(source.indexOf('stepsBlockingTestRun(nodes)')).toBeLessThan(source.indexOf('await startExecution('))
  })
})
