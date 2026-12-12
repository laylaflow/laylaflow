import React, { memo } from 'react';
import { Handle, Position, NodeProps } from '@xyflow/react';
import { UniversalWorkflowCard } from './UniversalWorkflowCard';
import { LaylaNode, useWorkflowStore } from '../store/useWorkflowStore';

// Distribute N ports evenly along a tile's vertical edge.
function getVerticalPortOffset(index: number, total: number, height = 96): number {
  if (total <= 1) return height / 2;
  const margin = 20;
  const span = height - margin * 2;
  return margin + (span / (total - 1)) * index;
}

// Distribute AI Hub sub-ports evenly along its 248px bottom edge.
function getHorizontalSubPortPercent(index: number, total: number): string {
  if (total <= 1) return '50%';
  const start = 14;
  const end = 86;
  return `${start + ((end - start) / (total - 1)) * index}%`;
}

export const LaylaFlowNodeAdapter = memo(
  function LaylaFlowNodeAdapter({ id, data, selected }: NodeProps<LaylaNode>) {
    const deleteNode = useWorkflowStore((s) => s.deleteNode);
    const setSelectedNodeId = useWorkflowStore((s) => s.setSelectedNodeId);
    const resolveApproval = useWorkflowStore((s) => s.resolveApproval);
    const maxPorts = Math.max(data.inputs.length, data.outputs.length, 1);
    const tileHeight =
      data.variant === 'satellite'
        ? 48
        : data.variant === 'ai_hub'
          ? 96
          : maxPorts > 2
            ? Math.max(96, maxPorts * 28 + 16)
            : 96;

    return (
      <div className="relative">
        {/* Left Target Handles */}
        {data.inputs.map((port, idx) => {
          const topOffset = getVerticalPortOffset(idx, data.inputs.length, tileHeight);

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
          const topOffset = getVerticalPortOffset(idx, data.outputs.length, tileHeight);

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
                style={{ left: getHorizontalSubPortPercent(idx, data.subPorts?.length ?? 0) }}
                className="!w-2.5 !h-2.5 !bg-white !border-[1.5px] !border-zinc-900"
              />
            );
          })}
      </div>
    );
  },
  (prev, next) => prev.selected === next.selected && prev.data === next.data
);
