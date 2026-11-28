import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

const read = (path: string) => readFileSync(path, 'utf8')

describe('Office app action step', () => {
  const runtime = read('src/services/virtual-office-runtime.ts')

  test('runs through the shared canvas executor instead of a copy', () => {
    expect(runtime).toContain("from '@/services/node-executors/integration-action'")
    expect(runtime).toContain('integrationActionExecutor.execute(')
    expect(runtime).toContain("type: 'integration_action'")
    expect(runtime).toContain('executionId: scope.runId')
  })

  test('checks the project belongs to the organization before any call', () => {
    const body = runtime.slice(runtime.indexOf('async function executeAppActionNode'))
    expect(body.indexOf(".eq('org_id', scope.orgId)")).toBeGreaterThan(-1)
    expect(body.indexOf(".eq('org_id', scope.orgId)")).toBeLessThan(body.indexOf('integrationActionExecutor.execute('))
    expect(body).toContain('APP_ACTION_SCOPE_DENIED')
  })

  test('provider failures keep the executor retry flag, so writes stay non-retryable', () => {
    expect(runtime).toContain('output.error.retryable === true')
    const executor = read('src/services/node-executors/integration-action.ts')
    expect(executor).toContain('isWriteOperation(operation)')
  })

  test('the node is validated at publish and accepted by both workflow routes', () => {
    expect(runtime).toContain("node.type === 'app_action'")
    expect(runtime).toContain("for (const field of ['projectId', 'credentialId', 'integration', 'operation'])")
    for (const route of ['src/app/api/v1/virtual-office/workflows/route.ts', 'src/app/api/v1/virtual-office/workflows/[workflowId]/route.ts']) {
      expect(read(route)).toContain("'app_action'")
    }
  })

  test('a failed app action is never replayed by the retry route', () => {
    const retry = read('src/app/api/v1/virtual-office/runs/[runId]/retry/route.ts')
    expect(retry).not.toContain('app_action')
  })

  test('the builder offers the step with app, operation, saved connection and inputs', () => {
    // Studio is a module family: the palette lives in the model, the
    // app-action editor in the config panel, the catalog fetch in the main file.
    const studio = [
      'src/components/virtual-office/office-workflow-studio.tsx',
      'src/components/virtual-office/office-flow-model.ts',
      'src/components/virtual-office/office-node-config-panel.tsx',
    ].map(read).join('\n')
    expect(studio).toContain("{ type: 'app_action', label: 'App action', group: 'Apps' }")
    expect(studio).toContain('data-testid="office-app-action-config"')
    expect(studio).toContain("'/api/v1/integrations'")
    expect(studio).toContain('credential.integration_id === config.integration')
  })
})
