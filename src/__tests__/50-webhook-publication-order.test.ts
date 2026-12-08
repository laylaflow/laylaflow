import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

describe('webhook durable publication ordering', () => {
  test('execution is persisted without queue publication until idempotency is finalized', () => {
    const handler = fs.readFileSync(path.join(root, 'src/services/webhook-handler.ts'), 'utf8')
    const persist = handler.indexOf("background: false, sourceWebhookId")
    const attach = handler.indexOf("rpc('attach_webhook_delivery'")
    const finish = handler.indexOf("rpc('finish_webhook_delivery'")
    const publish = handler.indexOf("await enqueue('executions'")
    expect(persist).toBeGreaterThan(-1)
    expect(attach).toBeGreaterThan(persist)
    expect(finish).toBeGreaterThan(attach)
    expect(publish).toBeGreaterThan(finish)
    expect(handler).toContain('queue recovery will publish it')
    expect(handler).not.toContain("status: 'failed'.*QUEUE_PUBLISH_FAILED")
  })
})
