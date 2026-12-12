import React, { useMemo, useCallback } from 'react';
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  MarkerType,
  useReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { useWorkflowStore } from '../store/useWorkflowStore';
import { LaylaFlowNodeAdapter } from './LaylaFlowNodeAdapter';
import { LaylaStepEdge } from './LaylaStepEdge';
import { LaylaNodePalette } from './LaylaNodePalette';
import { LaylaToolbar } from './LaylaToolbar';
import { NodeCatalogItem } from '../utils/nodeCatalog';
import { LaylaNodeInspector } from './LaylaNodeInspector';

const DRAG_MIME = 'application/laylaflow-node';

function readDroppedItem(e: React.DragEvent): NodeCatalogItem | null {
  const raw = e.dataTransfer.getData(DRAG_MIME);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as NodeCatalogItem;
    return parsed && typeof parsed.variant === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

function LaylaCanvasInner() {
  const { screenToFlowPosition } = useReactFlow();
  const nodes = useWorkflowStore((s) => s.nodes);
  const edges = useWorkflowStore((s) => s.edges);
  const onNodesChange = useWorkflowStore((s) => s.onNodesChange);
  const onEdgesChange = useWorkflowStore((s) => s.onEdgesChange);
  const onConnect = useWorkflowStore((s) => s.onConnect);
  const addNodeAtPosition = useWorkflowStore((s) => s.addNodeAtPosition);
  const setSelectedNodeId = useWorkflowStore((s) => s.setSelectedNodeId);
  const connectionError = useWorkflowStore((s) => s.connectionError);
  const clearConnectionError = useWorkflowStore((s) => s.clearConnectionError);

  const nodeTypes = useMemo(() => ({ universal: LaylaFlowNodeAdapter }), []);
  const edgeTypes = useMemo(() => ({ laylaStep: LaylaStepEdge }), []);

  const onDragOver = useCallback((e: React.DragEvent) => {
    if (!e.dataTransfer.types.includes(DRAG_MIME)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  }, []);

  const onDrop = useCallback(
    (e: React.DragEvent) => {
      const item = readDroppedItem(e);
      if (!item) return;
      e.preventDefault();
      const position = screenToFlowPosition({ x: e.clientX, y: e.clientY });
      addNodeAtPosition(item, position);
    },
    [screenToFlowPosition, addNodeAtPosition]
  );

  return (
    <div className="relative w-full h-screen bg-[#F4F5F7]">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        onNodeClick={(_, node) => setSelectedNodeId(node.id)}
        onPaneClick={() => setSelectedNodeId(null)}
        onDragOver={onDragOver}
        onDrop={onDrop}
        defaultEdgeOptions={{
          type: 'laylaStep',
          markerEnd: { type: MarkerType.ArrowClosed, color: '#18181b', width: 16, height: 16 },
        }}
        onlyRenderVisibleElements
        fitView
      >
        <LaylaToolbar />
        <LaylaNodePalette />
        <LaylaNodeInspector />
        {connectionError && (
          <div
            role="alert"
            className="pointer-events-auto fixed left-1/2 top-20 z-50 -translate-x-1/2 rounded-lg border border-rose-300 bg-white px-3 py-2 text-xs font-medium text-rose-700 shadow-sm"
          >
            <span>{connectionError}</span>
            <button
              type="button"
              onClick={clearConnectionError}
              className="ml-3 font-bold underline"
            >
              Dismiss
            </button>
          </div>
        )}
        <Background variant={BackgroundVariant.Dots} color="#CBD5E1" gap={20} size={1.2} />
        <Controls className="!bg-white !border !border-zinc-900 !rounded-lg !shadow-none" />
        <MiniMap
          nodeColor="#18181b"
          maskColor="rgba(244, 245, 247, 0.75)"
          className="!bg-white !border !border-zinc-900 !rounded-lg"
        />
      </ReactFlow>
    </div>
  );
}

export function LaylaCanvas() {
  return (
    <ReactFlowProvider>
      <LaylaCanvasInner />
    </ReactFlowProvider>
  );
}
