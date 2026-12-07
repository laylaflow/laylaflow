'use client'

import { useSyncExternalStore } from 'react'

/**
 * How the workflow canvas looks. "neon" is the dark glass design (compact cards, glowing curved connections);
 * "classic" is the original light canvas. The choice is a per-browser convenience: it lives in localStorage,
 * never in the workflow, so two people editing the same workflow can each pick their own look.
 */
export type CanvasStyle = 'neon' | 'classic'

export const CANVAS_STYLE_STORAGE_KEY = 'laylaflow:canvas-style'
export const DEFAULT_CANVAS_STYLE: CanvasStyle = 'neon'

/** Pure: anything that is not exactly "classic" or "neon" falls back to the default. */
export function parseCanvasStyle(value: unknown): CanvasStyle {
  return value === 'classic' || value === 'neon' ? value : DEFAULT_CANVAS_STYLE
}

let current: CanvasStyle = DEFAULT_CANVAS_STYLE
let loaded = false
const listeners = new Set<() => void>()

function readStored(): CanvasStyle {
  try {
    return parseCanvasStyle(window.localStorage.getItem(CANVAS_STYLE_STORAGE_KEY))
  } catch {
    return DEFAULT_CANVAS_STYLE
  }
}

export function getCanvasStyle(): CanvasStyle {
  if (!loaded && typeof window !== 'undefined') {
    current = readStored()
    loaded = true
  }
  return current
}

export function setCanvasStyle(next: CanvasStyle): void {
  current = parseCanvasStyle(next)
  loaded = true
  try {
    window.localStorage.setItem(CANVAS_STYLE_STORAGE_KEY, current)
  } catch {
    // Private window or blocked storage: the choice still applies until the page is closed.
  }
  listeners.forEach(listener => listener())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useCanvasStyle(): CanvasStyle {
  return useSyncExternalStore(subscribe, getCanvasStyle, () => DEFAULT_CANVAS_STYLE)
}

/** Colours shared by the neon cards, connections and canvas so the design reads as one system. */
export const NEON = Object.freeze({
  background: '#f5f6ff',
  purple: '#a855f7',
  cyan: '#38bdf8',
  glass: 'rgba(17, 24, 39, 0.75)',
  emerald: '#34d399',
  rose: '#fb7185',
  amber: '#fbbf24',
  slate: '#94a3b8',
})

/**
 * Category accent colors for the top border bar on neon cards.
 * Maps node types to a color that represents their category:
 *   Purple/Indigo: Triggers & AI Agents
 *   Blue: Actions & HTTP Requests
 *   Amber/Orange: Logic, Code & Routers
 *   Emerald/Teal: CRM & Success Branches
 *   Rose/Red: Error Handlers & Alerts
 */
export function nodeCategoryAccent(type: string): string {
  if (isTriggerNodeType(type) || type === 'ai_agent' || type === 'human_approval' || type === 'rag_query' || type === 'openai_completion' || type === 'format_social' || type === 'chat_model' || type === 'memory' || type === 'conversation_trigger') return NEON.purple
  if (type === 'http_request' || type === 'gmail_send' || type === 'slack_message' || type === 'whatsapp_message' || type === 'integration_action' || type === 'custom_connector' || type === 'data_store' || type === 'calendar_event') return NEON.cyan
  if (type === 'condition' || type === 'router' || type === 'code' || type === 'javascript' || type === 'formula' || type === 'mapper' || type === 'loop' || type === 'iterator' || type === 'aggregator' || type === 'merge' || type === 'set_variable' || type === 'delay' || type === 'sub_workflow' || type === 'mcp_tool') return NEON.amber
  if (type === 'spreadsheet' || type === 'github' || type === 'zendesk_ticket' || type === 'freshdesk_ticket' || type === 'helpscout_conversation') return NEON.emerald
  return NEON.slate
}

import { isTriggerNodeType } from '@/lib/canvas-graph'
