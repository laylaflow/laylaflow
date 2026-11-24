import { readFileSync } from 'node:fs'
import { describe, expect, test } from 'bun:test'

const src = readFileSync('src/components/layout/sidebar.tsx', 'utf8')

describe('sidebar Canvas item', () => {
  test('never ignores a click when no workflow is selected', () => {
    expect(src).not.toMatch(/item\.page === 'canvas' && !selectedWorkflowId\) return\n/)
    // It opens the latest workflow, or sends a person without a project to create one, or creates a workflow.
    expect(src).toContain('state.selectWorkflow(state.workflows[0].id)')
    expect(src).toContain("navigate('project')")
    expect(src).toContain('state.createWorkflow(state.selectedProjectId, name)')
  })
})
