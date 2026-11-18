import { useStore, type Node } from '@xyflow/react'

export interface ScreenBox { left: number; top: number; width: number; height: number }

/**
 * Projects flow coordinates into the canvas container's own pixel space.
 * Reads the viewport transform from the flow store, so it re-renders on every
 * pan and zoom with no DOM observers. Overlays that are siblings of the flow
 * element and absolutely positioned inside the same container use this.
 */
export function useFlowProjector() {
  const [tx, ty, zoom] = useStore(s => s.transform)
  return {
    zoom,
    point: (x: number, y: number) => ({ x: x * zoom + tx, y: y * zoom + ty }),
    /** A node's rectangle in container pixels. Sizes come from the measured node, scaled by zoom. */
    box: (node: Pick<Node, 'position' | 'measured' | 'width' | 'height'>, fallback = { width: 180, height: 60 }): ScreenBox => {
      const width = node.measured?.width ?? node.width ?? fallback.width
      const height = node.measured?.height ?? node.height ?? fallback.height
      return { left: node.position.x * zoom + tx, top: node.position.y * zoom + ty, width: width * zoom, height: height * zoom }
    },
  }
}

/** Centre of a node in flow coordinates. */
export function nodeCentre(node: Pick<Node, 'position' | 'measured' | 'width' | 'height'>): { x: number; y: number } {
  const width = node.measured?.width ?? node.width ?? 80
  const height = node.measured?.height ?? node.height ?? 40
  return { x: node.position.x + width / 2, y: node.position.y + height / 2 }
}

/**
 * Chooses a smooth-step clearance from the available endpoint gap. Short links
 * stay compact; longer links get more breathing room so parallel routes and
 * branch labels are less likely to crowd node ports. Values are flow pixels.
 */
export function connectorLaneOffset(sourceX: number, sourceY: number, targetX: number, targetY: number): number {
  const gap = Math.max(Math.abs(targetX - sourceX), Math.abs(targetY - sourceY))
  return Math.max(18, Math.min(44, Math.round(gap * 0.22)))
}
