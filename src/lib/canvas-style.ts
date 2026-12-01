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
