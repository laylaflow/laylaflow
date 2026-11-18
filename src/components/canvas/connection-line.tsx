'use client'

import { getSmoothStepPath, type ConnectionLineComponentProps } from '@xyflow/react'
import { CONNECTOR_CORNER_RADIUS, CONNECTOR_FAILED, CONNECTOR_FROM, CONNECTOR_TO } from '@/lib/connector-style'

/**
 * The line that follows the cursor while you drag from a port to another node.
 * Same right-angled lane as a finished connection: indigo while searching, teal when
 * the connection under the cursor is allowed, red and dashed when refused. A pill marks
 * where the connection would land.
 */
export function CanvasConnectionLine({ fromX, fromY, toX, toY, fromPosition, toPosition, connectionStatus }: ConnectionLineComponentProps) {
  const [path] = getSmoothStepPath({ sourceX: fromX, sourceY: fromY, sourcePosition: fromPosition, targetX: toX, targetY: toY, targetPosition: toPosition, borderRadius: CONNECTOR_CORNER_RADIUS, offset: 24 })
  const refused = connectionStatus === 'invalid'
  const color = refused ? CONNECTOR_FAILED : connectionStatus === 'valid' ? CONNECTOR_TO : CONNECTOR_FROM
  return (
    <g data-testid="connection-line" data-status={connectionStatus ?? 'searching'}>
      <path d={path} fill="none" stroke={color} strokeWidth={4} strokeOpacity={0.14} strokeLinecap="round" />
      <path d={path} fill="none" stroke={color} strokeWidth={1.75} strokeLinecap="round" strokeDasharray={refused ? '6 5' : undefined} />
      <rect x={toX - 5} y={toY - 8} width={10} height={16} rx={5} fill="white" stroke={color} strokeWidth={1.75} />
    </g>
  )
}
