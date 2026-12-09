'use client'

/**
 * The canvas furniture: the zoom bar in the bottom-left corner (zoom out, current zoom, zoom in, fit to screen, grid
 * on/off) and the mini map in the bottom-right corner.
 */
import { memo, useEffect, useState } from 'react'
import { MiniMap, Panel, useReactFlow, useViewport, type Node } from '@xyflow/react'
import { Grid3x3, Scan, ZoomIn, ZoomOut } from 'lucide-react'
import { cn } from '@/lib/utils'
import { isSubNodeType } from '@/lib/sub-nodes'


export function CanvasTelemetry() {
  const { x, y, zoom } = useViewport()
  return (
    <Panel position="top-left" className="!ml-[205px] !mt-3">
      <div className="lf-canvas-telemetry rounded border border-[#202A39] bg-[#0B0F16]/90 px-2.5 py-1.5 font-mono text-[8px] tracking-[.12em] text-[#91A0B5] shadow-lg">
        <span className="text-[#64748B]">GRID:</span> 12px
        <span className="mx-2 text-[#35445A]">|</span>
        <span className="text-[#64748B]">ZOOM:</span> {Math.round(zoom * 100)}%
        <span className="mx-2 text-[#35445A]">|</span>
        <span className="text-[#64748B]">X:</span> {Math.round(x)} <span className="text-[#64748B]">Y:</span> {Math.round(y)}
      </div>
    </Panel>
  )
}

const GRID_KEY = 'laylaflow:canvas-grid'

/** Whether the dotted grid is shown. Remembered per browser; falls back to on. */
export function useCanvasGrid(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(true)
  useEffect(() => {
    try {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- read once after mount so server and client render the same first frame
      if (window.localStorage.getItem(GRID_KEY) === 'off') setOn(false)
    } catch { /* storage unavailable: keep the grid on */ }
  }, [])
  const set = (next: boolean) => {
    setOn(next)
    try { window.localStorage.setItem(GRID_KEY, next ? 'on' : 'off') } catch { /* not remembered, still applied */ }
  }
  return [on, set]
}

const BOX = 'flex h-11 items-center rounded-lg border border-[#1E2533] bg-[#0D1017]/95 shadow-[0_8px_24px_-10px_rgba(0,0,0,0.7)] backdrop-blur'
const BAR_BUTTON = 'flex h-9 w-9 items-center justify-center rounded-md text-[#8291A6] transition-colors hover:bg-[#172333] hover:text-[#E2E8F0] disabled:opacity-40'

/** Bottom-left: zoom out · current zoom · zoom in, then fit to screen, then grid on/off, each in its own white box. */
export const ZoomBar = memo(function ZoomBar({ grid, onGridChange, minZoom, maxZoom }: { grid: boolean; onGridChange: (on: boolean) => void; minZoom: number; maxZoom: number }) {
  const { zoomIn, zoomOut, zoomTo, fitView } = useReactFlow()
  const { zoom } = useViewport()
  return (
    <Panel position="bottom-right" className="!m-4">
      <div data-testid="canvas-zoom-bar" className="flex items-center gap-2">
        <div className={cn(BOX, 'gap-0.5 px-1')}>
          <button type="button" className={BAR_BUTTON} aria-label="Zoom out" title="Zoom out" disabled={zoom <= minZoom + 0.001} onClick={() => { void zoomOut({ duration: 150 }) }}><ZoomOut className="h-[18px] w-[18px]" /></button>
          <button type="button" data-testid="canvas-zoom-level" className="h-9 min-w-[48px] rounded-md px-1 text-[11px] font-mono font-semibold tabular-nums text-[#DCE5F2] hover:bg-[#172333]" title="Reset to 100%" onClick={() => { void zoomTo(1, { duration: 150 }) }}>{Math.round(zoom * 100)}%</button>
          <input type="range" aria-label="Canvas zoom" min={minZoom} max={maxZoom} step={0.01} value={zoom}
            onChange={event => { void zoomTo(Number(event.target.value), { duration: 80 }) }}
            className="h-1.5 w-[76px] cursor-pointer accent-cyan-500" />
          <button type="button" className={BAR_BUTTON} aria-label="Zoom in" title="Zoom in" disabled={zoom >= maxZoom - 0.001} onClick={() => { void zoomIn({ duration: 150 }) }}><ZoomIn className="h-[18px] w-[18px]" /></button>
        </div>
        <div className={cn(BOX, 'px-1')}>
          <button type="button" className={BAR_BUTTON} aria-label="Fit the workflow to the screen" title="Fit to screen" onClick={() => { void fitView({ padding: 0.18, maxZoom: 1, duration: 250 }) }}><Scan className="h-[18px] w-[18px]" /></button>
        </div>
        <div className={cn(BOX, 'px-1')}>
          <button type="button" className={cn(BAR_BUTTON, grid && 'bg-[#172333] text-[#06B6D4]')} aria-label="Show the grid" aria-pressed={grid} title={grid ? 'Hide the grid' : 'Show the grid'} onClick={() => onGridChange(!grid)}><Grid3x3 className="h-[18px] w-[18px]" /></button>
        </div>
      </div>
    </Panel>
  )
})

function miniMapColour(node: Node): string {
  if (isSubNodeType(node.type ?? '')) return '#263144'
  const type = node.type ?? ''
  if (type === 'human_approval' || type.endsWith('_trigger') || type === 'trigger') return '#F59E0B'
  if (['ai_agent','openai_completion','rag_query','chat_model','memory','tool','format_social'].includes(type)) return '#8B5CF6'
  if (['condition','router','merge','iterator','aggregator','formula','mapper','transform','set_variable'].includes(type)) return '#06B6D4'
  if (type === 'slack_message' && String((node.data as Record<string, unknown>)?.route ?? '').includes('reject')) return '#EF4444'
  return '#10B981'
}
function miniMapStroke(node: Node): string {
  return miniMapColour(node)
}

export const CanvasMiniMap = memo(function CanvasMiniMap() {
  return (
    <MiniMap
      position="bottom-right"
      pannable
      zoomable
      nodeColor={miniMapColour}
      nodeStrokeColor={miniMapStroke}
      nodeStrokeWidth={2}
      nodeBorderRadius={8}
      bgColor="#0D1017"
      maskColor="rgba(7,9,13,0.62)"
      maskStrokeColor="#06B6D4"
      maskStrokeWidth={2}
      className="!m-4 overflow-hidden !rounded-lg !border !border-[#1E2533] !bg-[#0D1017] !shadow-[0_8px_24px_-10px_rgba(0,0,0,0.7)]"
      style={{ width: 200, height: 120 }}
      ariaLabel="Mini map"
    />
  )
})
