/**
 * LayPilot (internal name: jarvis) phase 0 wiring: saved conversations and the canvas view. These read the
 * source on purpose: the rules that matter here (whose rows a route may touch, what order the paid call and
 * the save happen in, what the browser may send) are properties of how the pieces are connected.
 */
import { describe, expect, it } from 'bun:test'
import fs from 'node:fs'

const read = (path: string) => fs.readFileSync(path, 'utf8')

describe('conversation routes', () => {
  const list = read('src/app/api/v1/jarvis/conversations/route.ts')
  const one = read('src/app/api/v1/jarvis/conversations/[id]/route.ts')

  it('only ever use the signed-in organization and person, never ids from the request', () => {
    for (const source of [list, one]) {
      expect(source).toContain('ctx.orgId, ctx.userId')
      expect(source).not.toMatch(/req\.json|searchParams|body\.(orgId|userId)/)
      expect(source).toContain("requireOrgRole(ctx, ['owner', 'admin', 'member'])")
    }
  })

  it('rate limit reads and deletes and validate the id', () => {
    expect(list).toContain('jarvis-conversations:')
    expect(list).toContain('jarvis-conversations-delete:')
    expect(one).toContain('jarvis-conversations:')
    expect(one).toContain('jarvis-conversations-delete:')
    expect(one).toContain('z.string().uuid()')
  })

  it("someone else's conversation is a plain 404, the same as a missing one", () => {
    expect(one).toContain("notFound('Conversation not found')")
    expect(one).not.toContain('forbidden(')
  })
})

describe('assistant route', () => {
  const chat = read('src/app/api/v1/jarvis/assistant/route.ts')

  it('accepts a conversation id and ids-only context, nothing free-form from the browser', () => {
    expect(chat).toContain('conversationId: z.string().uuid().optional()')
    expect(chat).toMatch(/context: z\.object\(\{\s*workflowId: z\.string\(\)\.min\(1\)\.max\(200\)\.nullish\(\),\s*nodeId: z\.string\(\)\.min\(1\)\.max\(200\)\.nullish\(\),\s*\}\)\.strict\(\)\.optional\(\)/)
    expect(chat).toContain('}).strict()')
  })

  it('continues a saved conversation from the stored copy and refuses one that is not the caller\'s', () => {
    expect(chat).toContain('loadHistoryForModel(supabaseConversationStore, ctx.orgId, ctx.userId, conversationId')
    expect(chat).toContain("notFound('Conversation not found')")
    expect(chat).toContain('history: turnHistory')
  })

  it('builds the view inside the already-verified project and passes it as view context', () => {
    expect(chat).toContain('buildJarvisViewContext({ projectId, workflowId: context.workflowId, nodeId: context.nodeId })')
    expect(chat).toContain('viewContext: view?.text ?? null')
  })

  it('saves only after the budget is settled, and a failed save never turns the answer into an error', () => {
    const settled = chat.indexOf('budgetOpen = false', chat.indexOf('finalizeAiRunBudget('))
    const saved = chat.indexOf('await saveTurn(supabaseConversationStore')
    expect(settled).toBeGreaterThan(-1)
    expect(saved).toBeGreaterThan(settled)
    const afterSave = chat.slice(saved)
    expect(afterSave).toContain('catch (error)')
    expect(afterSave).toContain("saveProblem = error instanceof ConversationError && error.code === 'FULL' ? 'full' : 'failed'")
    expect(afterSave).toContain('conversationId: savedConversationId, saveProblem')
  })
})

describe('drawer', () => {
  const drawer = read('src/components/jarvis/jarvis-drawer.tsx')

  it('sends the view only on the canvas, and only ids', () => {
    expect(drawer).toContain("currentPage === 'canvas' && selectedWorkflowId")
    expect(drawer).toContain('context: { workflowId: viewing.workflowId, nodeId: viewing.nodeId }')
  })

  it('a saved conversation continues on the server copy, not the browser history', () => {
    expect(drawer).toContain('const history = conversationId ? [] :')
    expect(drawer).toContain('...(conversationId ? { conversationId } : {})')
  })

  it('cards restored from history cannot be confirmed: their token was never stored', () => {
    expect(drawer).toContain('stored: true')
    expect(drawer).toContain('if (proposal.stored)')
    const storedBranch = drawer.slice(drawer.indexOf('if (proposal.stored)'), drawer.indexOf('const expired = state'))
    expect(storedBranch).not.toContain('jarvis-confirm')
    expect(storedBranch).not.toContain('onConfirm')
  })

  it('lists, opens and deletes through the conversation API and resumes only a recent chat', () => {
    expect(drawer).toContain("'/api/v1/jarvis/conversations'")
    expect(drawer).toContain('`/api/v1/jarvis/conversations/${id}`')
    expect(drawer).toContain('api.delete')
    expect(drawer).toContain('RESUME_WITHIN_MS = 12 * 60 * 60 * 1000')
  })
})

describe('data lifecycle', () => {
  it('the migration, its SQL test and the table names are all registered', () => {
    expect(fs.existsSync('supabase/migrations/0253_laypilot_conversations.sql')).toBe(true)
    expect(read('scripts/test-disposable-db.mjs')).toContain('supabase/tests/0253_laypilot_conversations.sql')
    const db = read('src/lib/db.ts')
    expect(db).toContain("laypilot_conversations: 'laypilot_conversations'")
    expect(db).toContain("laypilot_messages: 'laypilot_messages'")
  })

  it('the migration is service-role only, cascades, and erases a removed member', () => {
    const sql = read('supabase/migrations/0253_laypilot_conversations.sql')
    expect(sql).toContain('ENABLE ROW LEVEL SECURITY')
    expect(sql).toContain('REVOKE ALL ON TABLE public.laypilot_conversations FROM PUBLIC, anon, authenticated')
    expect(sql).toContain('REFERENCES auth.users(id) ON DELETE CASCADE')
    expect(sql).toContain('REFERENCES public.organizations(id) ON DELETE CASCADE')
    expect(sql).toContain('AFTER DELETE ON public.organization_members')
    // No column that could hold a confirmation token.
    expect(sql).not.toMatch(/^\s+(token|confirm\w*)\s+\w+/mi)
  })

  it('account export and erasure include saved conversations', () => {
    const gdpr = read('src/services/gdpr-service.ts')
    expect(gdpr).toContain('layPilotConversations')
    expect(gdpr).toContain("{ table: TABLES.laypilot_conversations, column: 'user_id' }")
  })

  it('the docs describe saved conversations and the view context', () => {
    const docs = read('docs/JARVIS.md')
    expect(docs).toContain('Saved conversations')
    expect(docs).toContain('What LayPilot can see')
  })
})
