import React, { memo } from 'react';
import { Handle, Position, NodeProps } from '@xyflow/react';
import { UniversalWorkflowCard } from './UniversalWorkflowCard';
import { LaylaNode, useWorkflowStore } from '../store/useWorkflowStore';

export const LaylaFlowNodeAdapter = memo(
  function LaylaFlowNodeAdapter({ id, data, selected }: NodeProps<LaylaNode>) {
    const deleteNode = useWorkflowStore((s) => s.deleteNode);
    const setSelectedNodeId = useWorkflowStore((s) => s.setSelectedNodeId);
    const resolveApproval = useWorkflowStore((s) => s.resolveApproval);

    return (
      <div className="relative">
        {/* Left Target Handles */}
        {data.inputs.map((port, idx) => {
          const topOffset =
            data.variant === 'satellite'
              ? 24
              : data.variant === 'ai_hub'
              ? 48
              : 48 + idx * 24;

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
          const total = data.outputs.length;
          const topOffset =
            total === 1
              ? 48
              : 32 + idx * 32; // Clean vertical spread for Router & Human Approval branches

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
            const leftPositions = ['18%', '50%', '82%'];
            return (
              <Handle
                key={sp.id}
                id={sp.id}
                type="source"
                position={Position.Bottom}
                style={{ left: leftPositions[idx] ?? '50%' }}
                className="!w-2.5 !h-2.5 !bg-white !border-[1.5px] !border-zinc-900"
              />
            );
          })}
      </div>
    );
  },
  (prev, next) => prev.selected === next.selected && prev.data === next.data
);
