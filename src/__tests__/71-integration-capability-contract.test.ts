import { describe, expect, it } from 'bun:test'
import { list as listIntegrationManifests } from '@/services/connector-sdk'
import { listOperations as listRuntimeOperations } from '@/services/connectors/registry'

const inlineOperations: Record<string, ReadonlySet<string>> = {
  slack: new Set(['send_message']),
  openai: new Set(['chat_completion']),
  anthropic: new Set(['message']),
}

describe('integration marketplace runtime contract', () => {
  it('marks an operation executable only when a runtime adapter exists', () => {
    for (const manifest of listIntegrationManifests()) {
      const registered = new Set(listRuntimeOperations(manifest.key))
      for (const operation of manifest.operations) {
        const expected = registered.has(operation.key)
          || inlineOperations[manifest.key]?.has(operation.key) === true
        expect(operation.runtimeAvailable).toBe(expected)
      }
    }
  })

  it('does not advertise Gmail send_email as executable without an adapter', () => {
    const gmail = listIntegrationManifests().find(manifest => manifest.key === 'gmail')
    expect(gmail).toBeDefined()
    expect(gmail?.operations.find(operation => operation.key === 'send_email')?.runtimeAvailable).toBe(false)
    expect(gmail?.operations.find(operation => operation.key === 'read_emails')?.runtimeAvailable).toBe(true)
  })

  it('recognizes implemented inline and registry operations', () => {
    const manifests = listIntegrationManifests()
    expect(manifests.find(manifest => manifest.key === 'slack')?.operations.find(operation => operation.key === 'send_message')?.runtimeAvailable).toBe(true)
    expect(manifests.find(manifest => manifest.key === 'openai')?.operations.find(operation => operation.key === 'embedding')?.runtimeAvailable).toBe(true)
    expect(manifests.find(manifest => manifest.key === 'github')?.operations.find(operation => operation.key === 'create_issue')?.runtimeAvailable).toBe(true)
  })
})
