import React from 'react';
import {
  BaseEdge,
  EdgeLabelRenderer,
  EdgeProps,
  getSmoothStepPath,
} from '@xyflow/react';
import { Plus } from 'lucide-react';
import { useWorkflowStore } from '../store/useWorkflowStore';

export interface LaylaEdgeData {
  label?: string;
  tone?: 'neutral' | 'info' | 'warning' | 'success' | 'danger';
  dashed?: boolean;
  showInsertButton?: boolean;
}

const BADGE_TONES: Record<NonNullable<LaylaEdgeData['tone']>, string> = {
  neutral: 'bg-white text-zinc-700 border-zinc-400',
  info: 'bg-sky-50 text-sky-800 border-sky-300',
  warning: 'bg-amber-50 text-amber-800 border-amber-300',
  success: 'bg-emerald-50 text-emerald-800 border-emerald-300',
  danger: 'bg-rose-50 text-rose-800 border-rose-300',
};

export function LaylaStepEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  data,
  markerEnd,
}: EdgeProps) {
  const edgeData = (data ?? {}) as LaylaEdgeData;
  const setPendingInsertEdgeId = useWorkflowStore((s) => s.setPendingInsertEdgeId);

  const [edgePath, labelX, labelY] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    borderRadius: 8, // Crisp architectural 90-degree step routing (prevents overlapping curves)
  });

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        markerEnd={markerEnd}
        style={{
          stroke: '#18181b',
          strokeWidth: 1.5,
          strokeDasharray: edgeData.dashed ? '4 4' : undefined,
        }}
      />

      {(edgeData.label || edgeData.showInsertButton) && (
        <EdgeLabelRenderer>
          <div
            style={{
              position: 'absolute',
              transform: `translate(-50%, -50%) translate(${labelX}px,${labelY}px)`,
              pointerEvents: 'all',
            }}
            className="nodrag nopan flex items-center gap-1.5"
          >
            {edgeData.label && (
              <span
                className={`px-2 py-0.5 text-[10px] font-mono font-semibold rounded border shadow-2xs ${
                  BADGE_TONES[edgeData.tone ?? 'neutral']
                }`}
              >
                {edgeData.label}
              </span>
            )}

            {edgeData.showInsertButton && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setPendingInsertEdgeId(id);
                }}
                title="Insert node on wire"
                className="w-5 h-5 rounded-full bg-white border-[1.5px] border-zinc-900 text-zinc-900 flex items-center justify-center hover:bg-zinc-900 hover:text-white transition-colors"
              >
                <Plus className="w-3 h-3 stroke-[2.5]" />
              </button>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}
