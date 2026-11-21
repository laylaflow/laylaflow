'use client'

/**
 * Circuit breaker overlay — shows a ⚡ badge on nodes whose
 * integration has tripped the circuit breaker (OPEN or HALF_OPEN).
 *
 * Differentiator vs Make / n8n: "error handling complexity — users
 * can't see when retries are exhausted." LaylaFlow now surfaces the
 * circuit breaker state directly on the canvas.
 *
 * Strictly additive: a sibling overlay. Reads from a new
 * /api/v1/circuit-breakers endpoint (polls every 15s) and renders a
 * ⚡ badge on nodes whose node type maps to a tripped breaker key.
 *
 * The breaker key is the integration key (e.g. "slack", "openai",
 * "github"). The overlay maps node types to integration keys.
 */

import { useEffect, useState } from 'react'
import { api } from '@/lib/api-client'
import { useReactFlow } from '@xyflow/react'
import { Zap } from 'lucide-react'

interface BreakerStats {
  state: string
  failures: number
  lastFailure: string | null
  openedAt: string | null
}

interface CircuitBreakersResponse {
  breakers: Record<string, BreakerStats>
  total: number
}

/** Map LaylaFlow node types to integration keys the circuit
 *  breaker uses. */
const NODE_TYPE_TO_INTEGRATION: Record<string, string> = {
  slack_message: 'slack',
  whatsapp_message: 'twilio',
  integration_action: 'connector',
  gmail_send: 'gmail',
  http_request: 'http',
  ai_agent: 'openai',
  openai_completion: 'openai',
  rag_query: 'openai',
  custom_connector: 'custom_connector',
  mcp_tool: 'mcp',
}

const POLL_INTERVAL_MS = 15_000

export function CircuitBreakerOverlay() {
  const [breakers, setBreakers] = useState<Record<string, BreakerStats>>({})
  const { getNodes } = useReactFlow()

  // Poll the circuit-breakers endpoint.
  useEffect(() => {
    let cancelled = false
    const poll = async () => {
      try {
        const res = await api.get<CircuitBreakersResponse>('/api/v1/circuit-breakers')
        if (!cancelled && res.success && res.data) {
          setBreakers(res.data.breakers)
        }
      } catch {
        // Silent — the endpoint may not be available in all envs.
      }
    }
    void poll()
    const timer = setInterval(poll, POLL_INTERVAL_MS)
    return () => { cancelled = true; clearInterval(timer) }
  }, [])

  if (Object.keys(breakers).length === 0) return null

  // Find nodes whose integration has tripped the breaker.
  const allNodes = getNodes()
  const trippedNodes: Array<{ nodeId: string; integrationKey: string; stats: BreakerStats }> = []
  for (const node of allNodes) {
    const integrationKey = NODE_TYPE_TO_INTEGRATION[node.type ?? ''] ?? null
    if (!integrationKey) continue
    const stats = breakers[integrationKey]
    if (!stats) continue
    trippedNodes.push({ nodeId: node.id, integrationKey, stats })
  }

  if (trippedNodes.length === 0) return null

  // Render a ⚡ badge at the top-right of each tripped node, using
  // screen-space projection (same pattern as the typed-edges-overlay).
  return (
    <div className="pointer-events-none absolute inset-0 z-20">
      {trippedNodes.map(({ nodeId, integrationKey, stats }) => {
        const node = allNodes.find(n => n.id === nodeId)
        if (!node || !node.width || !node.height) return null
        return (
          <CircuitBreakerBadge
            key={nodeId}
            nodeId={nodeId}
            integrationKey={integrationKey}
            state={stats.state}
            failures={stats.failures}
          />
        )
      })}
    </div>
  )
}

/** A single ⚡ badge rendered as a DOM element positioned at the
 *  node's top-right corner. We use absolute positioning inside the
 *  node's rendered DOM element (React Flow renders nodes as absolute
 *  divs with left/top) so we find the node element and append. */
function CircuitBreakerBadge({
  nodeId,
  integrationKey,
  state,
  failures,
}: {
  nodeId: string
  integrationKey: string
  state: string
  failures: number
}) {
  // Find the rendered node element in the DOM.
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null)

  useEffect(() => {
    const updatePosition = () => {
      const nodeEl = document.querySelector(`.react-flow__node[data-id="${nodeId}"]`) as HTMLElement | null
      if (!nodeEl) return
      const rect = nodeEl.getBoundingClientRect()
      setPosition({ left: rect.right - 28, top: rect.top - 8 })
    }
    updatePosition()
    // Re-position on pan/zoom via MutationObserver (same trick as other overlays).
    const pane = document.querySelector('.react-flow__pane') as HTMLElement | null
    const parent = pane?.parentElement
    if (!parent) return
    const observer = new MutationObserver(updatePosition)
    observer.observe(parent, { subtree: true, attributes: true, attributeFilter: ['style', 'class'] })
    return () => observer.disconnect()
  }, [nodeId])

  if (!position) return null

  const isOpen = state === 'OPEN'

  return (
    <div
      title={`Circuit breaker ${state} for "${integrationKey}" — ${failures} consecutive failures. ${isOpen ? 'All requests are failing fast.' : 'Probing to see if the service recovered.'}`}
      className="pointer-events-none absolute z-30 flex items-center justify-center rounded-full text-[9px] font-bold text-white shadow-sm animate-pulse"
      style={{
        left: position.left,
        top: position.top,
        width: 20,
        height: 20,
        backgroundColor: isOpen ? '#dc2626' : '#f59e0b',
      }}
    >
      <Zap className="h-3 w-3" />
    </div>
  )
}
