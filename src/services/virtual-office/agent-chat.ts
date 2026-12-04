// ===== Virtual Office — chat with a seated agent =====
//
// A test conversation with one AI Employee: same model, prompt, knowledge search and AI
// budget as a real desk run, but nothing is sent or changed anywhere. Not saved.

import { randomUUID } from 'node:crypto'
import { listAgents, listDesks } from './desk-assignment'
import { AGENT_BUDGET_REACHED_CODE } from './agent-limit-rules'
import { runDeskAgentOnModel } from './desk-agent-runner'
import { consultKnowledge } from './desk-knowledge'
import { stationsForDesk } from './desk-agent-model'

export interface ChatTurn { role: 'user' | 'agent'; content: string }

export type AgentChatResult =
  | { ok: true; reply: string; model: string; tokens: number; searched: string[] }
  | { ok: false; status: 404 | 422 | 429; message: string; code?: string }

const MAX_TURNS = 12
const MAX_MESSAGE = 4000

export function cleanHistory(value: unknown): ChatTurn[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((turn): turn is Record<string, unknown> => Boolean(turn) && typeof turn === 'object')
    .map(turn => ({ role: turn.role === 'agent' ? 'agent' as const : 'user' as const, content: String(turn.content ?? '').slice(0, MAX_MESSAGE) }))
    .filter(turn => turn.content.trim())
    .slice(-MAX_TURNS)
}

export async function chatWithAgent(orgId: string, agentId: string, message: string, history: ChatTurn[]): Promise<AgentChatResult> {
  const text = message.trim().slice(0, MAX_MESSAGE)
  if (!text) return { ok: false, status: 422, message: 'Write a message first.' }
  const agents = await listAgents(orgId)
  const agent = agents.find(candidate => candidate.id === agentId)
  if (!agent) return { ok: false, status: 404, message: 'That AI Employee was not found.' }
  const desk = agent.assignedDeskId ? (await listDesks(orgId)).find(candidate => candidate.id === agent.assignedDeskId) : undefined
  const chatId = `chat-${randomUUID()}`

  const stations = desk ? stationsForDesk(agent.allowedTools, desk.roleSlot) : stationsForDesk(agent.allowedTools, '')
  const lookup = desk
    ? await consultKnowledge({ orgId, runId: chatId, stepKey: 'chat', desk: { id: desk.id, deskCode: desk.deskCode }, query: text, stations })
    : { notes: [], toolCalls: [] }

  const result = await runDeskAgentOnModel({
    orgId, runId: chatId, stepKey: 'chat', agentModel: agent.model, agentId: agent.id,
    roleTitle: agent.roleTitle, agentName: agent.name, agentPrompt: agent.systemPrompt,
    subject: text, trigger: {},
    previous: history.map(turn => ({ label: turn.role === 'agent' ? `You (${agent.name}), earlier` : 'The person, earlier', output: { response: turn.content } })),
    knowledge: lookup.notes,
  })
  if (!result.ok) {
    return { ok: false, status: result.code === 'AI_BUDGET_EXCEEDED' || result.code === AGENT_BUDGET_REACHED_CODE ? 429 : 422, message: result.message, code: result.code }
  }
  return { ok: true, reply: result.response, model: result.model, tokens: result.tokens, searched: lookup.toolCalls.filter(call => call.status === 'ok').map(call => call.summary) }
}
