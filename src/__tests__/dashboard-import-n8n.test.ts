import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'fs'

const dialog = readFileSync('src/components/dashboard/import-n8n-dialog.tsx', 'utf8')
const dashboard = readFileSync('src/components/dashboard/dashboard-page.tsx', 'utf8')

describe('Import from n8n on the dashboard', () => {
  test('checking the migration never saves anything', () => {
    const start = dialog.indexOf('const checkMigration')
    const end = dialog.indexOf('const saveAsWorkflow')
    const check = dialog.slice(start, end)
    expect(check).toContain("format: 'workflow_json', workflow: source })")
    expect(check).not.toContain('save: true')
    expect(check).not.toContain('projectId')
  })

  test('saving is only enabled after a report exists and a project is chosen', () => {
    expect(dialog).toContain('disabled={!report || !projectId || saving || checking}')
  })

  test('saving creates an inactive workflow through the same route with save and projectId', () => {
    const start = dialog.indexOf('const saveAsWorkflow')
    const end = dialog.indexOf('return (', start)
    const save = dialog.slice(start, end)
    expect(save).toContain('projectId, save: true')
    expect(save).toContain('onSaved(res.data.workflowId)')
    expect(dialog).toContain('Saving creates an inactive workflow')
  })

  test('a saved workflow opens on the canvas and the dialog only closes on success', () => {
    expect(dashboard).toContain("onSaved={(workflowId) => { setImportOpen(false); selectWorkflow(workflowId); navigate('canvas') }}")
  })

  test('the existing New workflow button and the canvas import are unchanged', () => {
    expect(dashboard).toContain("{t('dashboard.newWorkflow')}")
    expect(dashboard).toContain('onClick={handleNewWorkflow}')
    const canvas = readFileSync('src/components/canvas/import-launcher.tsx', 'utf8')
    expect(canvas).toContain('ImportWorkflowModal')
  })

  test('file uploads are capped before they are read', () => {
    expect(dialog).toContain('const MAX_FILE_BYTES = 4 * 1024 * 1024')
    expect(dialog).toContain('if (file.size > MAX_FILE_BYTES)')
  })
})
