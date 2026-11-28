import { describe, expect, it } from 'bun:test'
import { list as listIntegrationManifests } from '@/services/connector-sdk'

// The full runtime-availability invariant (every manifest operation executable
// via registry or inline adapter) is owned by the connector conformance
// harness (215-connector-conformance.test.ts), which reads the production
// contract instead of duplicating it. This file keeps the marketplace-facing
// regression cases.
describe('integration marketplace runtime contract', () => {
  it('marks an operation executable only when a runtime adapter exists', () => {
    for (const manifest of listIntegrationManifests()) {
      for (const operation of manifest.operations) {
        // http_request.request is engine-native; all others are registry or
        // integration-manager inline adapters.
        expect(operation.runtimeAvailable).toBe(true)
      }
    }
  })

  it('advertises Gmail send_email after its provider adapter is registered', () => {
    const gmail = listIntegrationManifests().find(manifest => manifest.key === 'gmail')
    expect(gmail).toBeDefined()
    expect(gmail?.operations.find(operation => operation.key === 'send_email')?.runtimeAvailable).toBe(true)
    expect(gmail?.operations.find(operation => operation.key === 'read_emails')?.runtimeAvailable).toBe(true)
  })

  it('recognizes implemented inline and registry operations', () => {
    const manifests = listIntegrationManifests()
    expect(manifests.find(manifest => manifest.key === 'slack')?.operations.find(operation => operation.key === 'send_message')?.runtimeAvailable).toBe(true)
    expect(manifests.find(manifest => manifest.key === 'openai')?.operations.find(operation => operation.key === 'embedding')?.runtimeAvailable).toBe(true)
    expect(manifests.find(manifest => manifest.key === 'github')?.operations.find(operation => operation.key === 'create_issue')?.runtimeAvailable).toBe(true)
  })
})
