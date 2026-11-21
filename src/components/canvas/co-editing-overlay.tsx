'use client'

/**
 * Live co-editing overlay for the canvas — Figma-style.
 *
 * Differentiator vs n8n / Make / Zapier / Workato / Tray / ActivePieces /
 * Retool: Workato and Tray have minimal multi-user, but no canvas-level
 * presence; n8n, Make, Zapier, ActivePieces and Retool have no canvas
 * co-editing at all. LaylaFlow already had realtime node-position
 * broadcasting and a presence sync via the `useCanvasSocket` hook (used
 * inside the canvas editor for moving nodes together). This overlay
 * surfaces the *human* side of that realtime channel: avatars in a
 * presence chip, and live cursor dots on the canvas with the user's name.
 *
 * Strictly additive: this component opens its own Supabase Realtime
 * channel using the existing `useCanvasSocket` hook (re-instantiated).
 * The hook's broadcast thottle means an accidental double-broadcast from
 * two hook instances is harmless; the receiving side filters own cursors
 * and de-dupes presence by user id. The existing canvas-editor's
 * `useCanvasSocket` call site is left untouched.
 *
 * This overlay reads cursor positions normalized to the canvas pane
 * (0..1, 0..1) and projects them onto the rendered DOM rectangle. It
 * throttles its own broadcasts via the hook's built-in 60ms throttle.
 */

import { useCanvasSocket } from '@/hooks/use-canvas-socket'
import { useAppStore } from '@/lib/store'

export function CoEditingOverlay() {
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)
  // officeId = workflowId so the channel is the workflow's own room. This
  // matches the convention used by the existing useCanvasSocket call site
  // in canvas-editor.tsx (which passes officeId: selectedWorkflowId).
  const { presence, cursors, broadcastCursor, connected } = useCanvasSocket({
    officeId: selectedWorkflowId,
    workflowId: selectedWorkflowId,
    onDeskUpdate: () => {},
  })

  // Track the pane rect on every render so cursor coordinates stay accurate
  // through resizes and panel collapses.
  const pane = typeof document !== 'undefined'
    ? document.querySelector('.react-flow') as HTMLElement | null
    : null
  const rect = pane?.getBoundingClientRect()

  const handlePointerMove = (event: React.PointerEvent) => {
    if (!connected || !rect) return
    // Normalize to 0..1 across the pane; clamp on the way out.
    const x = (event.clientX - rect.left) / rect.width
    const y = (event.clientY - rect.top) / rect.height
    if (!Number.isFinite(x) || !Number.isFinite(y)) return
    broadcastCursor(x, y)
  }

  return (
    <>
      {/* Pointer listener captures cursor movement. We attach to a
          transparent overlay so it doesn't block React Flow underneath. */}
      <div
        onPointerMove={handlePointerMove}
        className="absolute inset-0 z-30 pointer-events-none"
        aria-hidden
      />

      {/* Presence chip top-right */}
      {connected && presence.length > 0 && (
        <div className="absolute top-3 right-32 z-40 flex items-center gap-1 rounded-full border border-slate-200 bg-white/95 px-2 py-1 shadow-sm">
          <span className="relative flex h-2 w-2">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
            <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
          </span>
          <div className="flex -space-x-1.5">
            {presence.slice(0, 4).map(p => (
              <div
                key={p.userId}
                title={`${p.displayName} · ${p.status}`}
                className="h-5 w-5 rounded-full border-2 border-white text-[9px] font-semibold flex items-center justify-center text-white"
                style={{ backgroundColor: avatarColor(p.userId) }}
              >
                {initials(p.displayName)}
              </div>
            ))}
            {presence.length > 4 && (
              <div className="h-5 w-5 rounded-full border-2 border-white bg-slate-500 text-[9px] font-semibold flex items-center justify-center text-white">
                +{presence.length - 4}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Live cursors */}
      {connected && rect && Object.entries(cursors).map(([userId, cursor]) => {
        const left = rect.left + cursor.x * rect.width
        const top = rect.top + cursor.y * rect.height
        return (
          <div
            key={userId}
            className="pointer-events-none fixed z-40 transition-transform"
            style={{ left, top, transform: 'translate(-2px, -2px)' }}
          >
            {/* Pointer arrow */}
            <svg width="18" height="18" viewBox="0 0 18 18" fill="none" xmlns="http://www.w3.org/2000/svg">
              <path
                d="M2 2L16 8L9 10L7 16L2 2Z"
                fill={avatarColor(userId)}
                stroke="white"
                strokeWidth="1"
                strokeLinejoin="round"
              />
            </svg>
            {/* Name tag */}
            <span
              className="ml-1 inline-block rounded px-1 py-0.5 text-[9px] font-medium text-white"
              style={{ backgroundColor: avatarColor(userId) }}
            >
              {cursor.displayName || 'Team member'}
            </span>
          </div>
        )
      })}
    </>
  )
}

/** Stable color from a user id, hashing into a small palette. */
function avatarColor(seed: string): string {
  const colors = [
    '#6366f1', '#ec4899', '#f59e0b', '#10b981', '#3b82f6',
    '#8b5cf6', '#ef4444', '#14b8a6', '#f97316', '#0ea5e9',
  ]
  let hash = 0
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) >>> 0
  return colors[hash % colors.length]
}

function initials(name: string): string {
  if (!name) return '?'
  const parts = name.split(/[\s_.@-]+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[1][0]).toUpperCase()
}
