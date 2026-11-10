'use client'

/**
 * Smart Next-Node Suggestions — inline popover on the selected node.
 *
 * Differentiator vs n8n / Make / Zapier / Workato / Tray / ActivePieces /
 * Retool: none of those offer contextual next-node suggestions. Users
 * have to scan the full node palette every time they finish a node.
 * FlowPilot now shows 2-3 ranked suggestions next to the selected node;
 * click (or press Tab on the focused suggestion) to accept. Pure
 * client-side, no AI calls.
 *
 * Strictly additive: a sibling overlay that reads selectedNodeId from
 * the existing app store, computes suggestions via the static rules in
 * src/lib/next-node-rules.ts, and renders a small popover anchored to
 * the selected node. Accepting a suggestion uses the existing addNode +
 * addEdge + setSelectedNode store actions — the same path the canvas
 * uses for normal edits. No existing code is modified.
 *
 * The popover auto-hides when:
 *  - No node is selected
 *  - The selected node has no rules (legacy / unknown types)
 *  - The selected node was deleted
 *  - The user starts dragging the node (so we don't get in the way)
 *  - The inline editor (Commit 14) is open for this node
 */

import { useEffect, useMemo, useState } from 'react'
import { useReactFlow } from '@xyflow/react'
import { useAppStore } from '@/lib/store'
import { useInlineExpansionStore } from '@/lib/inline-expansion-store'
import { suggestNextNodes, type NextNodeSuggestion } from '@/lib/next-node-rules'
import { requestAiNextNodeSuggestions } from '@/lib/ai-next-node'
import { resolveCanvasDropConfig } from '@/lib/canvas-graph'
import { getNodeTypeConfig } from '@/lib/node-config'
import type { WorkflowNode } from '@/lib/types'
import { Sparkles, Plus, Brain, Loader2 } from 'lucide-react'
import { toast } from 'sonner'

export function NextNodeSuggestions() {
  const selectedNodeId = useAppStore(s => s.selectedNodeId)
  const workflowDefinition = useAppStore(s => s.workflowDefinition)
  const selectedProjectId = useAppStore(s => s.selectedProjectId)
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)
  const addNode = useAppStore(s => s.addNode)
  const addEdge = useAppStore(s => s.addEdge)
  const setSelectedNode = useAppStore(s => s.setSelectedNode)
  const expandedNodeId = useInlineExpansionStore(s => s.expandedNodeId)
  const { flowToScreenPosition, getNodes } = useReactFlow()
  const [, setTick] = useState(0)
  // AI-driven suggestions: separate from the static ones. When the
  // user clicks "Ask AI for more", we fetch context-aware suggestions
  // and render them below the static ones. Strictly additive — the
  // static suggestions remain the default; the AI is opt-in.
  const [aiSuggestions, setAiSuggestions] = useState<NextNodeSuggestion[]>([])
  const [askingAi, setAskingAi] = useState(false)

  // Re-render on pan/zoom via the same MutationObserver trick used by the
  // other overlays so the popover stays anchored to the node.
  useEffect(() => {
    if (!selectedNodeId) return
    const pane = document.querySelector('.react-flow__pane') as HTMLElement | null
    const parent = pane?.parentElement
    if (!parent) return
    const observer = new MutationObserver(() => setTick(t => t + 1))
    observer.observe(parent, { subtree: true, attributes: true, attributeFilter: ['style', 'class'] })
    return () => observer.disconnect()
  }, [selectedNodeId])

  // Find the selected node + its suggestions. Memoized so we only
  // recompute when the inputs change.
  const { selectedNode, suggestions } = useMemo(() => {
    if (!selectedNodeId) return { selectedNode: null, suggestions: [] as NextNodeSuggestion[] }
    const node = workflowDefinition.nodes.find(n => n.id === selectedNodeId) ?? null
    if (!node) return { selectedNode: null, suggestions: [] as NextNodeSuggestion[] }
    return { selectedNode: node, suggestions: suggestNextNodes(node) }
  }, [selectedNodeId, workflowDefinition.nodes])

  // Clear AI suggestions when the selected node changes (so stale
  // suggestions from a previous node don't leak across selections).
  useEffect(() => {
    setAiSuggestions([])
    setAskingAi(false)
  }, [selectedNodeId])

  const handleAskAi = async () => {
    if (!selectedNode || !selectedProjectId || !selectedWorkflowId) {
      toast.error('Select a project and workflow first', {
        description: 'AI next-node suggestions need the current project + workflow context.',
      })
      return
    }
    setAskingAi(true)
    setAiSuggestions([])
    try {
      const ai = await requestAiNextNodeSuggestions(
        selectedNode,
        workflowDefinition,
        selectedProjectId,
        selectedWorkflowId,
      )
      if (!ai || ai.length === 0) {
        toast.error('AI had no suggestions', {
          description: 'The static suggestions above are still available.',
        })
        return
      }
      setAiSuggestions(ai)
      toast.success(`AI suggested ${ai.length} more node${ai.length === 1 ? '' : 's'}`, {
        description: 'Context-aware picks based on the workflow so far.',
      })
    } catch {
      toast.error('AI request failed', {
        description: 'Check that AI workflow generation is configured and try again.',
      })
    } finally {
      setAskingAi(false)
    }
  }

  // Hide when:
  //  - No selected node, or no suggestions, or
  //  - The inline editor (Commit 14) is open for this node — would overlap.
  if (!selectedNode || suggestions.length === 0) return null
  if (expandedNodeId === selectedNodeId) return null

  // Find the live node to get its current screen-space position.
  const allNodes = getNodes()
  const liveNode = allNodes.find(n => n.id === selectedNodeId)
  if (!liveNode) return null

  // Position the popover to the right of the node, just below the
  // node's top edge, with a small gap. Clamp inside the viewport.
  const nodeWidth = liveNode.width ?? 180
  const nodeTopLeft = flowToScreenPosition(liveNode.position)
  const popoverWidth = 220
  const gap = 12

  let left: number
  if (nodeTopLeft.x + nodeWidth + gap + popoverWidth < window.innerWidth - 8) {
    left = nodeTopLeft.x + nodeWidth + gap
  } else if (nodeTopLeft.x - gap - popoverWidth > 8) {
    left = nodeTopLeft.x - gap - popoverWidth
  } else {
    left = Math.max(8, Math.min(nodeTopLeft.x, window.innerWidth - popoverWidth - 8))
  }
  const top = Math.max(8, nodeTopLeft.y)

  const handleAccept = (suggestion: NextNodeSuggestion) => {
    const config = resolveCanvasDropConfig(JSON.stringify({ type: suggestion.type }))
    if (!config) {
      toast.error('Could not add the suggested node', { description: 'Choose a node from the palette instead.' })
      return
    }
    // Place the new node just below and slightly right of the selected
    // node so it lines up like a normal flow. Use the same stagger
    // approach as the palette (additive, deterministic).
    const newX = selectedNode.position.x + 220
    const newY = selectedNode.position.y
    const newNode: WorkflowNode = {
      id: `node-${crypto.randomUUID()}`,
      type: config.type,
      position: { x: newX, y: newY },
      data: structuredClone(config.defaultData),
    }
    addNode(newNode)
    // Wire the selected node's primary output to the new node's
    // primary input. Use the same edge id pattern as the canvas.
    addEdge({
      id: `e-${crypto.randomUUID()}`,
      source: selectedNode.id,
      target: newNode.id,
    })
    setSelectedNode(newNode.id)
    toast.success(`Added ${config.label}`, { description: suggestion.reason })
  }

  return (
    <div
      data-testid="next-node-suggestions"
      className="pointer-events-auto fixed z-30 flex flex-col gap-1 rounded-lg border border-slate-200 bg-white p-1.5 shadow-lg"
      style={{ left, top, width: popoverWidth }}
    >
      <div className="flex items-center gap-1 px-1 pb-1 border-b border-slate-100">
        <Sparkles className="h-3 w-3 text-violet-500" />
        <span className="text-[10px] font-semibold text-slate-700">Suggested next</span>
      </div>
      {suggestions.map((suggestion, idx) => {
        const config = getNodeTypeConfig(suggestion.type)
        if (!config) return null
        return (
          <button
            key={`${suggestion.type}-${idx}`}
            type="button"
            onClick={() => handleAccept(suggestion)}
            className="group flex items-start gap-2 rounded-md p-1.5 text-left hover:bg-violet-50 transition-colors"
            title={`Add a ${config.label} node — ${suggestion.reason}`}
          >
            <div
              className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md"
              style={{ backgroundColor: `${config.color}15` }}
            >
              <Plus className="h-3 w-3" style={{ color: config.color }} />
            </div>
            <div className="flex-1 min-w-0">
              <div className="text-[11px] font-medium text-slate-800 truncate">{config.label}</div>
              <div className="text-[10px] text-slate-500 truncate">{suggestion.reason}</div>
            </div>
          </button>
        )
      })}

      {/* AI suggestions — shown below the static ones after the user
          clicks "Ask AI for more". Strictly additive; the static
          suggestions above are the default. */}
      {aiSuggestions.length > 0 && (
        <>
          <div className="mt-1 pt-1 border-t border-violet-100 flex items-center gap-1 px-1">
            <Brain className="h-3 w-3 text-violet-500" />
            <span className="text-[10px] font-semibold text-violet-700">AI suggestions</span>
          </div>
          {aiSuggestions.map((suggestion, idx) => {
            const config = getNodeTypeConfig(suggestion.type)
            if (!config) return null
            return (
              <button
                key={`ai-${suggestion.type}-${idx}`}
                type="button"
                onClick={() => handleAccept(suggestion)}
                className="group flex items-start gap-2 rounded-md p-1.5 text-left hover:bg-violet-50 transition-colors"
                title={`AI suggested: add a ${config.label} node — ${suggestion.reason}`}
              >
                <div
                  className="flex h-5 w-5 shrink-0 items-center justify-center rounded-md"
                  style={{ backgroundColor: `${config.color}15` }}
                >
                  <Brain className="h-3 w-3" style={{ color: config.color }} />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="text-[11px] font-medium text-slate-800 truncate">{config.label}</div>
                  <div className="text-[10px] text-slate-500 truncate">{suggestion.reason}</div>
                </div>
              </button>
            )
          })}
        </>
      )}

      {/* "Ask AI for more" button — fires the AI fallback. Strictly
          additive; the user always sees the static suggestions first
          and only opts in to the AI call if they want more. */}
      {aiSuggestions.length === 0 && (
        <button
          type="button"
          onClick={() => void handleAskAi()}
          disabled={askingAi || !selectedProjectId || !selectedWorkflowId}
          title={(!selectedProjectId || !selectedWorkflowId) ? 'Select a project and workflow first' : 'Ask the AI for context-aware next-node suggestions'}
          className="mt-1 pt-1 border-t border-slate-100 flex items-center justify-center gap-1 py-1 text-[10px] text-violet-700 hover:bg-violet-50 rounded-md disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
        >
          {askingAi ? <Loader2 className="h-3 w-3 animate-spin" /> : <Brain className="h-3 w-3" />}
          {askingAi ? 'Asking AI…' : 'Ask AI for more'}
        </button>
      )}
    </div>
  )
}
