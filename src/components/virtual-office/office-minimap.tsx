'use client'

/**
 * Office mini-map — corner zoom-out for large offices.
 *
 * The Virtual Office is already unique; this commit makes it usable at
 * scale — when the office has 12+ desks, a small overview appears in the
 * bottom-right corner showing every desk as a dot, color-coded by workflow
 * health (active/running/failed/inactive/unassigned). Hovering a dot
 * reveals the member name.
 *
 * Strictly additive: a sibling overlay the existing virtual-office-page
 * renders at the end of its <main>. No existing UI is modified; the
 * mini-map returns null for small offices (< 12 desks) so it never
 * clutters a tiny team.
 *
 * The mini-map reads the desks from a prop (the page already holds the
 * list) and projects them using pure helpers from src/lib/office-minimap.
 * No backend changes, no realtime integration — the page's existing
 * refresh + realtime handlers already update desks, which flow into
 * the mini-map as a prop.
 */

import { useMemo } from 'react'
import { useAppStore } from '@/lib/store'
import { computeDeskWorkflowHealth } from '@/lib/office-desk-health'
import {
  projectOfficeToMiniMap,
  MINIMAP_COLORS,
  shouldShowMiniMap,
  type MiniDesk,
  type MiniMapConfig,
} from '@/lib/office-minimap'

export interface OfficeMiniMapProps {
  /** The office desks to render. Only the structural fields are required;
   *  the workflow status is inferred inside this component from the
   *  existing app-store workflows + executions arrays. */
  desks: readonly MiniDesk[]
  agentDesks?: readonly (MiniDesk & { model?: string; status?: string })[]
  /** Optional config overrides (width/height/padding in px). */
  config?: MiniMapConfig
  /** Optional callback when the user clicks a mini-map dot. Useful for
   *  a future "scroll to desk" affordance. */
  onSelectDesk?: (deskId: string) => void
  onSelectAgent?: (deskId: string) => void
}

export function OfficeMiniMap({ desks, agentDesks = [], config, onSelectDesk, onSelectAgent }: OfficeMiniMapProps) {
  const workflows = useAppStore(s => s.workflows)
  const executions = useAppStore(s => s.executions)

  // Enrich each desk with its inferred workflow status before projecting.
  // The projection itself only needs positionX/Y + workflowStatus, so this
  // is the bridge between the store's execution data and the pure layout
  // helpers in src/lib/office-minimap.
  //
  // The minimap's color palette intentionally collapses 'invalid' into
  // 'inactive' — invalid workflows render with the same grey dot as
  // inactive ones, since the minimap is too small to surface the
  // distinction meaningfully (the per-desk chip from Commit 9 already
  // surfaces 'invalid' on the desk card itself).
  const enriched = useMemo<MiniDesk[]>(
    () => desks.map(desk => {
      if (desk.workflowStatus) return desk
      const health = computeDeskWorkflowHealth(desk.assignedWorkflowId ?? null, workflows, executions)
      const minimapStatus: MiniDesk['workflowStatus'] =
        health.status === 'invalid' ? 'inactive' : health.status
      return { ...desk, workflowStatus: minimapStatus }
    }),
    [desks, workflows, executions],
  )

  const enrichedAgents = useMemo<MiniDesk[]>(
    () => agentDesks.map(desk => ({
      ...desk,
      memberName: desk.model || 'AI agent',
      workflowStatus: desk.status === 'active' ? 'running' : desk.status === 'failed' ? 'failed' : 'inactive',
    })),
    [agentDesks],
  )
  const allDesks = useMemo(() => [...enriched, ...enrichedAgents], [enriched, enrichedAgents])
  const desksById = useMemo(() => new Map(allDesks.map(desk => [desk.id, desk])), [allDesks])
  const agentDeskIds = useMemo(() => new Set(enrichedAgents.map(desk => desk.id)), [enrichedAgents])

  // Memoize the projection so it only re-runs when the office floor changes.
  const boxes = useMemo(
    () => projectOfficeToMiniMap(allDesks, config),
    [allDesks, config],
  )

  // Hide for tiny offices to keep the floor uncluttered.
  if (!shouldShowMiniMap(allDesks)) return null

  const widthPx = config?.widthPx ?? 180
  const heightPx = config?.heightPx ?? 120

  return (
    <div
      data-testid="office-minimap"
      className="pointer-events-none fixed bottom-3 right-3 z-50 rounded-lg border border-white/10 bg-slate-900/95 p-1 shadow-lg"
      style={{ width: widthPx + 8, height: heightPx + 8 }}
    >
      <div
        className="relative"
        style={{ width: widthPx, height: heightPx }}
      >
        {boxes.map(box => {
          // Find the original desk for hover hint + click target.
          const desk = desksById.get(box.key)
          const isAgent = agentDeskIds.has(box.key)
          return (
            <button
              key={box.key}
              type="button"
              onClick={() => { if (isAgent) onSelectAgent?.(box.key); else onSelectDesk?.(box.key) }}
              disabled={isAgent ? !onSelectAgent : !onSelectDesk}
              title={desk?.memberName ?? 'Desk'}
              aria-label={`${desk?.memberName ?? 'Desk'}${desk?.workflowStatus ? ` · ${desk.workflowStatus}` : ''}`}
              className={`pointer-events-auto absolute rounded-sm ${MINIMAP_COLORS[box.color]} hover:ring-2 hover:ring-violet-400 transition-transform hover:scale-125`}
              style={{
                left: box.left,
                top: box.top,
                width: Math.max(2, box.width - 1),
                height: Math.max(2, box.height - 1),
              }}
            />
          )
        })}
      </div>
      <div className="mt-0.5 text-[9px] text-slate-500 text-center">
        {allDesks.length} workstations · {enrichedAgents.length} AI
      </div>
    </div>
  )
}
