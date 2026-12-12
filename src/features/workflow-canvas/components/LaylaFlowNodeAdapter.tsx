import React, { memo } from 'react';
import { Handle, Position, NodeProps } from '@xyflow/react';
import { UniversalWorkflowCard } from './UniversalWorkflowCard';
import { LaylaNode, useWorkflowStore } from '../store/useWorkflowStore';

// Distribute side ports evenly while keeping them clear of the tile edges.
const getPortTopOffset = (index: number, total: number, tileHeight = 96) => {
  if (total <= 1) return tileHeight / 2;
  const padding = 20;
  const usable = tileHeight - padding * 2;
  return padding + (usable / (total - 1)) * index;
};

// Distribute AI Hub sub-ports evenly across the bottom edge.
const getSubPortLeftPercent = (index: number, total: number) => {
  if (total <= 1) return '50%';
  const start = 14;
  const end = 86;
  const pct = start + ((end - start) / (total - 1)) * index;
  return `${pct}%`;
};

export const LaylaFlowNodeAdapter = memo(
  function LaylaFlowNodeAdapter({ id, data, selected }: NodeProps<LaylaNode>) {
    const deleteNode = useWorkflowStore((s) => s.deleteNode);
    const setSelectedNodeId = useWorkflowStore((s) => s.setSelectedNodeId);
    const resolveApproval = useWorkflowStore((s) => s.resolveApproval);

    return (
      <div className="relative">
        {/* Left Target Handles */}
        {data.inputs.map((port, idx) => {
          const topOffset = getPortTopOffset(idx, data.inputs.length);

          return (
            <Handle
              key={port.id}
              id={port.id}
              type="target"
              position={data.variant === 'satellite' ? Position.Top : Position.Left}
              style={data.variant === 'satellite' ? undefined : { top: topOffset }}
              className="!w-3 !h-3 !bg-white !border-[1.5px] !border-zinc-900 hover:!scale-125 transition-transform"
            />
          );
        })}

        <UniversalWorkflowCard
          data={data}
          selected={selected}
          onSelect={setSelectedNodeId}
          onDeleteNode={deleteNode}
          onApprove={resolveApproval}
        />

        {/* Right Source Handles */}
        {data.outputs.map((port, idx) => {
          const topOffset = getPortTopOffset(idx, data.outputs.length);

          return (
            <React.Fragment key={port.id}>
              <Handle
                id={port.id}
                type="source"
                position={Position.Right}
                style={{ top: topOffset }}
                className="!w-3 !h-3 !bg-white !border-[1.5px] !border-zinc-900 hover:!scale-125 transition-transform"
              />
              <span
                className="pointer-events-none absolute z-10 whitespace-nowrap rounded bg-white/95 px-1 text-[9px] font-semibold text-zinc-700"
                style={{ top: topOffset - 7, left: 'calc(100% + 8px)' }}
              >
                {port.label ?? port.id}
              </span>
            </React.Fragment>
          );
        })}

        {/* Bottom Sub-Node Handles (AI Orchestrator Hub Only) */}
        {data.variant === 'ai_hub' &&
          (data.subPorts ?? []).map((sp, idx) => {
            return (
              <Handle
                key={sp.id}
                id={sp.id}
                type="source"
                position={Position.Bottom}
                style={{ left: getSubPortLeftPercent(idx, data.subPorts?.length ?? 0) }}
                className="!w-2.5 !h-2.5 !bg-white !border-[1.5px] !border-zinc-900"
              />
            );
          })}
      </div>
    );
  },
  (prev, next) => prev.selected === next.selected && prev.data === next.data
);
