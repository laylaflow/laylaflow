'use client'

import { getBezierPath, type ConnectionLineComponentProps } from '@xyflow/react'

/**
 * The line that follows the cursor while you drag from a port to another node.
 * It is bold and coloured by whether the connection under the cursor is allowed:
 * green for allowed (or still searching), red for refused. An end dot marks
 * where the connection would land.
 */
export function CanvasConnectionLine({ fromX, fromY, toX, toY, fromPosition, toPosition, connectionStatus }: ConnectionLineComponentProps) {
  const [path] = getBezierPath({ sourceX: fromX, sourceY: fromY, sourcePosition: fromPosition, targetX: toX, targetY: toY, targetPosition: toPosition })
  const refused = connectionStatus === 'invalid'
  const color = refused ? '#e11d48' : '#10b981'
  return (
    <g data-testid="connection-line" data-status={connectionStatus ?? 'searching'}>
      <path d={path} fill="none" stroke={color} strokeWidth={6} strokeOpacity={0.18} strokeLinecap="round" />
      <path d={path} fill="none" stroke={color} strokeWidth={2.5} strokeLinecap="round" strokeDasharray={refused ? '6 5' : undefined} />
      <circle cx={fromX} cy={fromY} r={4} fill={color} />
      <circle cx={toX} cy={toY} r={6} fill="white" stroke={color} strokeWidth={2.5} />
    </g>
  )
}
