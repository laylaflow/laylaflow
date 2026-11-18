'use client'

import { getSmoothStepPath, type ConnectionLineComponentProps } from '@xyflow/react'

/**
 * The line that follows the cursor while you drag from a port to another node.
 * It is bold and coloured by whether the connection under the cursor is allowed:
 * green for allowed (or still searching), red for refused. An end dot marks
 * where the connection would land.
 */
export function CanvasConnectionLine({ fromX, fromY, toX, toY, fromPosition, toPosition, connectionStatus }: ConnectionLineComponentProps) {
  const [path] = getSmoothStepPath({ sourceX: fromX, sourceY: fromY, sourcePosition: fromPosition, targetX: toX, targetY: toY, targetPosition: toPosition, borderRadius: 14, offset: 24 })
  const refused = connectionStatus === 'invalid'
  const color = refused ? '#e11d48' : connectionStatus === 'valid' ? '#14b8a6' : '#4f46e5'
  return (
    <g data-testid="connection-line" data-status={connectionStatus ?? 'searching'}>
      <path d={path} fill="none" stroke={color} strokeWidth={4} strokeOpacity={0.14} strokeLinecap="round" />
      <path d={path} fill="none" stroke={color} strokeWidth={1.75} strokeLinecap="round" strokeDasharray={refused ? '6 5' : undefined} />
      <rect x={fromX - 5} y={fromY - 3} width={10} height={6} rx={3} fill={color} />
      <rect x={toX - 5} y={toY - 6} width={10} height={12} rx={5} fill="white" stroke={color} strokeWidth={1.75} />
    </g>
  )
}
