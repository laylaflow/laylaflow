import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { requiredApiTokenScope, tokenHasScope } from '@/lib/api-token-scopes'
import { checkWorkflowFiles, buildWorkflowExportFile, FILE_CHECK_MAX_FILES } from '@/services/git-sync'

const definition = {
  nodes: [
    { id: 'trigger', type: 'manual_trigger', position: { x: 0, y: 0 }, data: { label: 'Start' } },
    { id: 'js', type: 'javascript', position: { x: 100, y: 0 }, data: { label: 'Compute', code: 'return 1' } },
  ],
  edges: [{ id: 'e1', source: 'trigger', target: 'js' }],
  variables: [],
}
const good = buildWorkflowExportFile({ id: 'wf-1', name: 'Good', description: '', version: 1, definition }, { instance: 'x', exportedBy: 'u' })

describe('workflow file check (pull request validation)', () => {
  test('passes a real export, fails broken ones with a plain reason each', () => {
    const noTrigger = JSON.stringify({ format: 'laylaflow-workflow', version: 1, workflow: { name: 'Bad', definition: { nodes: [{ id: 'js', type: 'javascript', position: { x: 0, y: 0 }, data: { code: 'return 1' } }], edges: [], variables: [] } }, credentials: [] })
    const r = checkWorkflowFiles([
      { path: 'a.json', content: good },
      { path: 'b.json', content: '{nope' },
      { path: 'c.json', content: JSON.stringify({ hello: 1 }) },
      { path: 'd.json', content: noTrigger },
      { path: 'e.json', content: 'x'.repeat(1024 * 1024 + 1) },
    ])
    expect(r.map(x => x.ok)).toEqual([true, false, false, false, false])
    expect(r[0].name).toBe('Good')
    expect(r[1].errors[0]).toBe('not valid JSON')
    expect(r[2].errors[0]).toContain('not a laylaflow-workflow export')
    expect(r[3].errors.length).toBeGreaterThan(0)
    expect(r[4].errors[0]).toContain('1 MB')
  })
  test('is capped and never throws on odd input', () => {
    const many = Array.from({ length: FILE_CHECK_MAX_FILES + 20 }, (_, i) => ({ path: `f${i}.json`, content: '[]' }))
    expect(checkWorkflowFiles(many)).toHaveLength(FILE_CHECK_MAX_FILES)
  })
  test('a CI token needs only workflows:read, and only for this exact route', () => {
    const need = requiredApiTokenScope('/api/v1/workflows/validate-files', 'POST')
    expect(need).toBe('workflows:read')
    expect(tokenHasScope(['workflows:read'], need)).toBe(true)
    expect(tokenHasScope(['projects:read'], need)).toBe(false)
    expect(requiredApiTokenScope('/api/v1/workflows/validate-files', 'GET')).toBeNull()
    expect(requiredApiTokenScope('/api/v1/workflows/abc', 'POST')).toBe('workflows:write')
    expect(requiredApiTokenScope('/api/v1/git-sync/export', 'POST')).toBeNull()
  })
  test('the route is bounded and the example action matches the response shape', () => {
    const route = readFileSync('src/app/api/v1/workflows/validate-files/route.ts', 'utf8')
    expect(route).toContain('readBoundedRequestJson')
    expect(route).toContain('checkWorkflowFiles')
    expect(route).not.toContain('supabase')
    const yml = readFileSync('.github/examples/laylaflow-check.yml', 'utf8')
    expect(yml).toContain('/api/v1/workflows/validate-files')
    expect(yml).toContain('.data.ok == true')
    expect(yml).toContain('workflows:read')
  })
})
