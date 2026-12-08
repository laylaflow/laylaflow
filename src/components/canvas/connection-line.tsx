'use client'

import { getBezierPath, type ConnectionLineComponentProps } from '@xyflow/react'
import { CONNECTOR_FAILED, CONNECTOR_APPROVED } from '@/lib/connector-style'

/**
 * The line that follows the cursor while you drag from a port to another step: the same smooth curve as a finished
 * connection, green while the connection under the cursor is allowed (or still searching) and dashed red when it
 * is refused. A dot marks where the connection would land.
 */
export function CanvasConnectionLine({ fromX, fromY, toX, toY, fromPosition, toPosition, connectionStatus }: ConnectionLineComponentProps) {
  const [path] = getBezierPath({ sourceX: fromX, sourceY: fromY, sourcePosition: fromPosition, targetX: toX, targetY: toY, targetPosition: toPosition, curvature: 0.35 })
  const refused = connectionStatus === 'invalid'
  const color = refused ? CONNECTOR_FAILED : connectionStatus === 'valid' ? CONNECTOR_APPROVED : '#64748b'
  return (
    <g data-testid="connection-line" data-status={connectionStatus ?? 'searching'}>
      <path d={path} fill="none" stroke={color} strokeWidth={6} strokeOpacity={0.14} strokeLinecap="round" />
      <path d={path} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeDasharray={refused ? '6 5' : undefined} />
      <circle cx={fromX} cy={fromY} r={3.5} fill={color} />
      <circle cx={toX} cy={toY} r={5} fill="white" stroke={color} strokeWidth={2} />
    </g>
  )
}
