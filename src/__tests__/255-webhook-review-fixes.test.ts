import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

const src = (p: string) => readFileSync(p, 'utf8')

describe('webhook review fixes (source contracts)', () => {
  test("the '*' event subscription means no filter in the receiver", () => {
    const h = src('src/services/webhook-handler.ts')
    expect(h).toContain("eventTypes.length > 0 && !eventTypes.includes('*')")
    expect(h).toContain('filtersEvents && locallyAuthenticatedEventType')
  })

  test('PATCH lets Telegram webhooks reach the secret-rotation branch', () => {
    const r = src('src/app/api/v1/webhooks/[id]/route.ts')
    expect(r).toContain("['stripe', 'github', 'shopify', 'telegram'].includes(signatureType)")
    expect(r).toContain("signatureType === 'telegram' && input.signingSecret !== undefined")
  })

  test('deleting a GitHub hook accepts the same credential fields creation accepts', () => {
    const r = src('src/app/api/v1/webhooks/[id]/route.ts')
    const del = r.slice(r.indexOf('async DELETE('))
    expect(del).toContain('credentialData.botToken')
  })

  test('the health sweep purges the delivery ledger and resets alert dedup every cycle, even with no stale hooks', () => {
    const s = src('src/services/webhook-health-sweep.ts')
    expect(s).toContain("rpc('cleanup_webhook_deliveries')")
    expect(s).toContain('sweepCycle % DEDUP_RESET_EVERY_CYCLES === 0')
    // runs from the scheduler wrapper, not inside the early-returning sweep
    expect(s).toMatch(/async function sweepCycleOnce[\s\S]*runWebhookHealthMaintenance\(\)/)
  })
})

describe('queue payloads for webhook and form triggers', () => {
  test('execution jobs never carry the raw trigger payload', () => {
    for (const file of ['src/services/webhook-handler.ts', 'src/services/form-handler.ts']) {
      const s = src(file)
      const i = s.indexOf("enqueue('executions'")
      expect(i).toBeGreaterThan(-1)
      const call = s.slice(i, s.indexOf('{ jobId: executionId }', i)).replace(/\/\/.*$/gm, '')
      expect(call).not.toContain('triggerData')
    }
  })
})

describe('schedule trigger resync', () => {
  test('re-validating an unchanged schedule keeps its pending next_run_at', () => {
    const s = src('src/services/schedule-trigger-sync.ts')
    expect(s).toContain(".select('id, cron, timezone, enabled, next_run_at')")
    expect(s).toContain('if (unchanged) delete updatePayload.next_run_at')
    expect(s).toContain('row.cron === node.cron')
    expect(s).toContain('row.timezone === node.timezone')
  })
})

describe('Google Docs/Slides listing', () => {
  test('list operations go through the Drive API, not a non-existent Docs/Slides list endpoint', () => {
    for (const [file, mime] of [
      ['src/services/connectors/google-docs.ts', 'application/vnd.google-apps.document'],
      ['src/services/connectors/google-slides.ts', 'application/vnd.google-apps.presentation'],
    ]) {
      const s = src(file)
      expect(s).toContain('https://www.googleapis.com/drive/v3/files')
      expect(s).toContain(mime)
      expect(s).not.toContain('`${BASE}/documents`')
      expect(s).not.toContain('`${BASE}/presentations`')
      expect(s).toContain('async testConnection')
    }
  })
})

describe('Bluesky and Splitwise endpoints', () => {
  test('use the real provider method names', () => {
    const bsky = src('src/services/connectors/bluesky.ts')
    expect(bsky).toContain('app.bsky.actor.getProfile?actor=')
    expect(bsky).toContain('app.bsky.feed.getAuthorFeed?actor=')
    expect(bsky).not.toContain('com.atproto.repo.getProfile')
    const sw = src('src/services/connectors/splitwise.ts')
    expect(sw).toContain('`${BASE}/get_expenses`')
    expect(sw).not.toContain('`${BASE}/expenses`')
  })
})

describe('Figma token header', () => {
  test('personal access tokens use X-Figma-Token; OAuth tokens use Bearer', () => {
    const s = src('src/services/connectors/figma.ts')
    expect(s).toContain("headers['X-Figma-Token'] = personalToken")
    expect(s).toContain('headers.Authorization = `Bearer ${oauthToken}`')
    expect(s).toContain('async testConnection')
  })
})

describe('virtual office agent desks', () => {
  test('every run gets a desk (children linked to their parent), a missing office is created on demand, late completions show failed', () => {
    const audit = src('src/services/agent-run-audit.ts')
    expect(audit).toContain('if (memberRow) {')
    expect(audit).toContain('...(params.parentRunId ? { parentRunId: params.parentRunId } : {})')
    expect(audit).toContain("status: committed ? params.status : 'failed'")
    const desks = src('src/services/virtual-office-agent-desks.ts')
    expect(desks).toContain("error.code === 'P0002'")
    expect(desks).toContain("rpc('ensure_virtual_office_desks'")
    expect(desks).toContain('ensureVirtualOffice(supabaseAdmin, params.orgId)')
  })
})

describe('virtual office approvals', () => {
  test('expired pending proposals are not listed as awaiting sign-off', () => {
    const s = src('src/app/api/v1/virtual-office/approvals/route.ts')
    expect(s).toContain('expires_at.is.null,expires_at.gt.')
  })
})

describe('office pack install', () => {
  test('creation failures are reported, not folded into skipped', () => {
    const s = src('src/services/office-packs.ts')
    expect(s).toContain('failed.push(roleInput.name)')
    expect(s).toContain('existing.has(roleInput.name.toLowerCase())')
    const r = src('src/app/api/v1/virtual-office/packs/[packKey]/install/route.ts')
    expect(r).toContain('result.failed.length > 0')
  })
})

describe('virtual office agent desk read failures', () => {
  test('a failed agent desk read is flagged to the page instead of looking like no agents', () => {
    expect(src('src/services/virtual-office-agent-desks.ts')).toContain('onError?.()')
    expect(src('src/app/api/v1/virtual-office/route.ts')).toContain('ok({ office, desks, departments: [...departmentById.values()], agentDesks, agentDesksUnavailable })')
    const page = src('src/components/virtual-office/virtual-office-page.tsx')
    expect(page).toContain('agentDesksUnavailable')
    expect(page).toContain('Live agent desks could not be loaded')
  })
})

describe('HTTP node request body', () => {
  test('object bodies default to a JSON Content-Type unless the author set one', () => {
    const s = src('src/services/node-executors/http.ts')
    // The Content-Type now comes from the shared body encoder, which sets application/json for object bodies.
    expect(src('src/lib/http-request-options.ts')).toContain("contentType: 'application/json'")
    expect(s).toContain("fetchHeaders['Content-Type'] = encoded.contentType")
    expect(s).toContain("key.toLowerCase() === 'content-type'")
  })
})

describe('Bluesky login', () => {
  test('a handle and app password open a session; text creates a plain post', () => {
    const s = src('src/services/connectors/bluesky.ts')
    expect(s).toContain('com.atproto.server.createSession')
    expect(s).toContain('async function bluesky_session')
    expect(s).toContain("collection: 'app.bsky.feed.post'")
    expect(s.match(/await bluesky_session\(ctx\)/g)?.length).toBe(4)
    expect(s).not.toContain("if (!token) return { data: null, error: 'Bluesky API key is required' }")
  })
})

describe('OpenAI sampling parameters', () => {
  test('gpt-5 and o-series models get max_completion_tokens and no temperature', async () => {
    const { openAiSamplingParams } = await import('../services/node-executors/shared')
    expect(openAiSamplingParams('gpt-5', 100, 0.7)).toEqual({ max_completion_tokens: 100 })
    expect(openAiSamplingParams('o3-mini', 100, 0.7)).toEqual({ max_completion_tokens: 100 })
    expect(openAiSamplingParams('gpt-4o', 100, 0.7)).toEqual({ max_tokens: 100, temperature: 0.7 })
    expect(openAiSamplingParams('gpt-4o-mini', 100, 0.2)).toEqual({ max_tokens: 100, temperature: 0.2 })
  })
  test('both OpenAI call sites use the helper', () => {
    const ai = src('src/services/node-executors/ai.ts')
    expect(ai.match(/openAiSamplingParams\(/g)?.length).toBe(2)
  })
})

describe('OpenAI sampling parameters in the orchestrator and OpenAI integration', () => {
  test('both build requests through the helper', () => {
    expect(src('src/services/ai-orchestrator.ts')).toContain('...openAiSamplingParams(model, maxTokens, temperature)')
    expect(src('src/services/integration-manager.ts')).toContain('openAiSamplingParams(model, Number(input.max_tokens), Number(input.temperature))')
  })
})

describe('CircleCI auth header and extra connection tests', () => {
  test('CircleCI sends the documented Circle-Token header; new probes exist', () => {
    const circle = src('src/services/connectors/circle-ci.ts')
    expect(circle).toContain("headers['Circle-Token'] = token")
    expect(circle).not.toContain("headers['X-API-Key']")
    for (const f of ['circle-ci', 'bitbucket', 'marketo', 'bluesky']) {
      expect(src(`src/services/connectors/${f}.ts`)).toContain('async testConnection')
    }
    // Marketo's base URL is user-provided, so its probe must use the public-host transport.
    const marketo = src('src/services/connectors/marketo.ts')
    expect(marketo.slice(marketo.indexOf('async testConnection'))).not.toContain('fetchWithoutRedirects')
  })
})

describe('Hire Agent runs a role end to end', () => {
  test('the role-run route is owner/admin only and goes through the governed agent run', () => {
    const route = src('src/app/api/v1/virtual-office/agents/run/route.ts')
    expect(route).toContain("requireOrgRole(ctx, ['owner', 'admin'])")
    expect(route).toContain("from '@/app/api/v1/ai/agent/run/route'")
    expect(route).toContain('getOfficeAgentRole(roleId, ctx.orgId)')
    expect(route).toContain('buildSystemPrompt(')
    expect(route).toContain('loadStoredProviderKeys(ctx.orgId)')
    // The provider key is never returned to the browser.
    expect(route).not.toMatch(/ok\(\{[^}]*apiKey/)
  })
  test('roles in the Hire Agent menu are clickable and start a run; the floor refreshes while an agent works', () => {
    const button = src('src/components/virtual-office/hire-agent-button.tsx')
    expect(button).toContain("'/api/v1/virtual-office/agents/run'")
    expect(button).toContain('onClick={() => { setOpen(false); setHiring(role) }}')
    const page = src('src/components/virtual-office/virtual-office-page.tsx')
    expect(page).toContain('<HireAgentButton onRunStateChange={onAgentRunState} />')
    expect(page).toContain('setInterval(() => void refresh()')
    expect(page).toContain('<ApprovalDeskBanner refreshToken={approvalsRefresh} />')
  })
})

describe('Virtual Office floor review fixes', () => {
  test('a desk cannot be dropped on an agent desk; the floor sizes rows for agent desks; minimap dots scroll to the desk', () => {
    const page = src('src/components/virtual-office/virtual-office-page.tsx')
    expect(page).toContain('deskAtCell(agentDesks, target)')
    expect(page).toContain('...agentDesks.map(desk => desk.positionY + 2)')
    expect(page).toContain('<OfficeMiniMap desks={floorDesks} agentDesks={floorAgentDesks} onSelectDesk={deskId => { if (floorView === \'arrange\') { showDesk(deskId); return }')
  })
  test('baserow and nocodb send the auth headers those APIs document; magento and nocodb have probes', () => {
    const baserow = src('src/services/connectors/baserow.ts')
    expect(baserow).toContain('`${scheme} ${token}`')
    expect(baserow).not.toContain('`Bearer ${')
    const nocodb = src('src/services/connectors/nocodb.ts')
    expect(nocodb).toContain("headers['xc-token'] = token")
    for (const f of ['nocodb', 'magento']) expect(src(`src/services/connectors/${f}.ts`)).toContain('async testConnection')
  })
  test('newer gpt families use max_completion_tokens', () => {
    expect(src('src/services/node-executors/shared.ts')).toContain('/^(gpt-[5-9]|o\\d)/i')
  })
})

describe('OAuth connect buttons reflect server setup', () => {
  test('the manifest reports whether the provider has a client id and secret, and the UI blocks the dead end', () => {
    const sdk = src('src/services/connector-sdk.ts')
    expect(sdk).toContain('oauthProvider?.config.clientId && oauthProvider.config.clientSecret')
    expect(sdk).toContain('oauthConfigured,')
    expect(src('src/components/integrations/credentials-page.tsx')).toContain("oauthNotSetUp ? 'OAuth not set up yet'")
    expect(src('src/components/canvas/connect-app-prompt.tsx')).toContain('integration.oauthConfigured !== false')
  })
})

describe('Automation Hub marketplace search', () => {
  test('apps can be searched and filtered by category', () => {
    const hub = src('src/components/automation/automation-hub-page.tsx')
    expect(hub).toContain('id="app-marketplace-search"')
    expect(hub).toContain('filteredApps.map(')
    expect(hub).toContain("aria-label=\"App categories\"")
  })
})

describe('FAQ, social and customer-reply starters use the tables', () => {
  test('the three starters exist and read or write a Table (data store)', () => {
    const templates = src('src/lib/starter-templates.ts')
    for (const id of ['faq-auto-answer', 'social-content-calendar', 'customer-reply-approval']) expect(templates).toContain(`id: '${id}'`)
    expect(templates).toContain("storeName: 'FAQ'")
    expect(templates).toContain("storeName: 'Content calendar'")
    expect(templates).toContain("storeName: 'Support log'")
  })
})

describe('Instagram comment reply starter', () => {
  test('is wired to the polling trigger and the reply operation, with approval in between', () => {
    const templates = src('src/lib/starter-templates.ts')
    const start = templates.indexOf("id: 'instagram-comment-faq-reply'")
    expect(start).toBeGreaterThan(-1)
    const block = templates.slice(start, templates.indexOf("id: 'customer-reply-approval'"))
    expect(block).toContain("integration: 'instagram', event: 'new_comment'")
    expect(block).toContain("operation: 'reply_to_comment'")
    expect(block).toContain("comment_id: '{{ event.payload.id }}'")
    expect(block.indexOf("'human_approval'")).toBeGreaterThan(-1)
    expect(block.indexOf("'human_approval'")).toBeLessThan(block.indexOf("'integration_action'"))
  })
})

describe('Messenger inbound starter', () => {
  test('reads the messaging payload, skips echoes, and approves before sending', () => {
    const templates = src('src/lib/starter-templates.ts')
    const start = templates.indexOf("id: 'messenger-inbound-faq-reply'")
    expect(start).toBeGreaterThan(-1)
    const block = templates.slice(start, templates.indexOf("id: 'instagram-comment-lead-capture'"))
    expect(block).toContain('webhook.trigger.entry.0.messaging.0.message.text')
    expect(block).toContain('webhook.trigger.entry.0.messaging.0.sender.id')
    expect(block).toContain('is_echo')
    expect(block).toContain("integration: 'facebook_messenger'")
    expect(block.indexOf("'human_approval'")).toBeLessThan(block.indexOf("'integration_action'"))
  })
})

describe('WhatsApp inbound starter', () => {
  test('reads the nested Meta payload and ignores delivery receipts', () => {
    const templates = src('src/lib/starter-templates.ts')
    const start = templates.indexOf("id: 'whatsapp-inbound-faq-reply'")
    expect(start).toBeGreaterThan(-1)
    const block = templates.slice(start, templates.indexOf("id: 'customer-reply-approval'"))
    expect(block).toContain('webhook.trigger.entry.0.changes.0.value.messages.0.text.body')
    expect(block).toContain('webhook.trigger.entry.0.changes.0.value.messages.0.from')
    expect(block).toContain("label: 'Is it a text message?'")
    expect(block.indexOf("'human_approval'")).toBeLessThan(block.indexOf("'whatsapp_message'"))
  })
})

describe('Facebook Pages marketplace branding', () => {
  test('uses its own Facebook logo in the integration manifest and marketplace card', () => {
    const sdk = src('src/services/connector-sdk.ts')
    const hub = src('src/components/automation/automation-hub-page.tsx')
    const logo = src('public/integrations/facebook-pages.svg')
    expect(sdk).toContain("logoUrl: '/integrations/facebook-pages.svg'")
    expect(hub).toContain('app.logoUrl ? <img')
    expect(hub).toContain("app.key === 'facebook_pages' ? '/integrations/facebook-pages.svg'")
    expect(logo).toContain('#1877F2')
    const panel = src('src/components/canvas/property-panel.tsx')
    expect(panel).toContain("'facebook_pages'")
    expect(panel).toContain("'publish_reel'")
    expect(panel).toContain("'publish_'")
    expect(panel).toContain("'reply_'")
    const executor = src('src/services/node-executors/integration-action.ts')
    expect(executor).toContain("'facebook_pages'")
    expect(executor).toContain("'publish_reel'")
  })
})
