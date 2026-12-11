import { create } from 'zustand';
import { immer } from 'zustand/middleware/immer';
import {
  type Node,
  type Edge,
  type OnNodesChange,
  type OnEdgesChange,
  type Connection,
  applyNodeChanges,
  applyEdgeChanges,
} from '@xyflow/react';
import type { UniversalNodeData } from '../types/workflow-node';
import { createNodeFromTemplate, type NodeCatalogItem } from '../utils/nodeCatalog';

export type LaylaNode = Node<UniversalNodeData, 'universal'>;

const INITIAL_NODES: LaylaNode[] = [
  {
    id: 'trigger-1',
    type: 'universal',
    position: { x: 40, y: 180 },
    data: {
      id: 'trigger-1',
      variant: 'trigger',
      title: 'Webhook Trigger',
      subtitle: 'POST /v1/refunds',
      iconKey: 'webhook',
      status: 'success',
      badgeText: '200 OK',
      accentColor: 'emerald',
      inputs: [],
      outputs: [{ id: 'out', dataType: 'json' }],
      config: {},
    },
  },
  {
    id: 'ai-hub-1',
    type: 'universal',
    position: { x: 240, y: 165 },
    data: {
      id: 'ai-hub-1',
      variant: 'ai_hub',
      title: 'AI Orchestrator Hub',
      subtitle: 'Claude 3.7 Sonnet',
      iconKey: 'ai',
      status: 'success',
      badgeText: '98% Confidence',
      inputs: [{ id: 'in', dataType: 'json' }],
      outputs: [{ id: 'out', dataType: 'json' }],
      subPorts: [
        { id: 'sp-model', label: 'Model', dataType: 'subnode' },
        { id: 'sp-memory', label: 'Memory', dataType: 'subnode' },
        { id: 'sp-tools', label: 'Tools', dataType: 'subnode' },
      ],
      config: {},
    },
  },
  {
    id: 'sat-model',
    type: 'universal',
    position: { x: 235, y: 340 },
    data: {
      id: 'sat-model',
      variant: 'satellite',
      title: 'LLM Model',
      iconKey: 'model',
      status: 'idle',
      inputs: [{ id: 'in', dataType: 'subnode' }],
      outputs: [],
      config: {},
    },
  },
  {
    id: 'sat-memory',
    type: 'universal',
    position: { x: 330, y: 340 },
    data: {
      id: 'sat-memory',
      variant: 'satellite',
      title: 'Vector Memory',
      iconKey: 'memory',
      status: 'idle',
      inputs: [{ id: 'in', dataType: 'subnode' }],
      outputs: [],
      config: {},
    },
  },
  {
    id: 'sat-tool',
    type: 'universal',
    position: { x: 425, y: 340 },
    data: {
      id: 'sat-tool',
      variant: 'satellite',
      title: 'CRM Tool',
      iconKey: 'tool',
      status: 'idle',
      inputs: [{ id: 'in', dataType: 'subnode' }],
      outputs: [],
      config: {},
    },
  },
  {
    id: 'router-1',
    type: 'universal',
    position: { x: 580, y: 180 },
    data: {
      id: 'router-1',
      variant: 'router',
      title: 'Confidence Router',
      subtitle: 'Threshold Evaluation',
      iconKey: 'router',
      status: 'idle',
      inputs: [{ id: 'in', dataType: 'json' }],
      outputs: [
        { id: 'auto', dataType: 'json' },
        { id: 'review', dataType: 'json' },
      ],
      config: { expression: 'IF confidence >= 0.90' },
    },
  },
  {
    id: 'crm-1',
    type: 'universal',
    position: { x: 820, y: 90 },
    data: {
      id: 'crm-1',
      variant: 'action',
      title: 'Update CRM',
      subtitle: 'Sync Customer Ticket',
      iconKey: 'crm',
      status: 'idle',
      inputs: [{ id: 'in', dataType: 'json' }],
      outputs: [{ id: 'out', dataType: 'json' }],
      config: {},
    },
  },
  {
    id: 'human-1',
    type: 'universal',
    position: { x: 800, y: 310 },
    data: {
      id: 'human-1',
      variant: 'human_approval',
      title: 'Human-in-the-Loop',
      subtitle: 'Escalation Review',
      iconKey: 'human',
      status: 'awaiting_approval',
      badgeText: 'SLA: 08:42',
      inputs: [{ id: 'in', dataType: 'json' }],
      outputs: [
        { id: 'approved', dataType: 'json' },
        { id: 'rejected', dataType: 'json' },
      ],
      config: { reviewer: 'Sarah Jenkins (Ops)' },
    },
  },
  {
    id: 'stripe-1',
    type: 'universal',
    position: { x: 1120, y: 90 },
    data: {
      id: 'stripe-1',
      variant: 'action',
      title: 'Stripe Refund',
      subtitle: 'Execute Payout',
      iconKey: 'stripe',
      status: 'idle',
      inputs: [{ id: 'in', dataType: 'json' }],
      outputs: [],
      config: {},
    },
  },
  {
    id: 'slack-1',
    type: 'universal',
    position: { x: 1120, y: 310 },
    data: {
      id: 'slack-1',
      variant: 'action',
      title: 'Slack Escalation',
      subtitle: 'Alert #refunds',
      iconKey: 'slack',
      status: 'idle',
      inputs: [{ id: 'in', dataType: 'json' }],
      outputs: [],
      config: {},
    },
  },
];

const INITIAL_EDGES: Edge[] = [
  { id: 'e1', source: 'trigger-1', sourceHandle: 'out', target: 'ai-hub-1', targetHandle: 'in', type: 'laylaStep', data: { showInsertButton: true } },
  { id: 'e2', source: 'ai-hub-1', sourceHandle: 'out', target: 'router-1', targetHandle: 'in', type: 'laylaStep', data: { showInsertButton: true } },
  { id: 'e-sub1', source: 'ai-hub-1', sourceHandle: 'sp-model', target: 'sat-model', targetHandle: 'in', type: 'laylaStep', data: { dashed: true } },
  { id: 'e-sub2', source: 'ai-hub-1', sourceHandle: 'sp-memory', target: 'sat-memory', targetHandle: 'in', type: 'laylaStep', data: { dashed: true } },
  { id: 'e-sub3', source: 'ai-hub-1', sourceHandle: 'sp-tools', target: 'sat-tool', targetHandle: 'in', type: 'laylaStep', data: { dashed: true } },
  { id: 'e3', source: 'router-1', sourceHandle: 'auto', target: 'crm-1', targetHandle: 'in', type: 'laylaStep', data: { label: 'AUTO >= 0.9', tone: 'info' } },
  { id: 'e4', source: 'router-1', sourceHandle: 'review', target: 'human-1', targetHandle: 'in', type: 'laylaStep', data: { label: 'REVIEW < 0.9', tone: 'warning' } },
  { id: 'e5', source: 'crm-1', sourceHandle: 'out', target: 'stripe-1', targetHandle: 'in', type: 'laylaStep' },
  { id: 'e6', source: 'human-1', sourceHandle: 'approved', target: 'stripe-1', targetHandle: 'in', type: 'laylaStep', data: { label: 'APPROVED', tone: 'success' } },
  { id: 'e7', source: 'human-1', sourceHandle: 'rejected', target: 'slack-1', targetHandle: 'in', type: 'laylaStep', data: { label: 'REJECTED', tone: 'danger' } },
];

// Collision-proof edge ids: a counter combined with a timestamp, so two
// connections made in the same millisecond still get distinct ids.
let edgeSequence = 0;
const nextEdgeId = (): string => {
  edgeSequence += 1;
  return `e_${Date.now().toString(36)}_${edgeSequence}`;
};

let nodeSequence = 0;
const nextNodeId = (): string => {
  nodeSequence += 1;
  return `node_${Date.now().toString(36)}_${nodeSequence}`;
};

const HISTORY_LIMIT = 50;

export interface HistorySnapshot {
  nodes: LaylaNode[];
  edges: Edge[];
}

// One user gesture can fire onEdgesChange and onNodesChange in the same tick.
// React Flow's deleteElements does this. Only the first call in a tick records
// history, so one gesture is one undo step.
let historyTickOpen = false;
const claimHistoryTick = (): boolean => {
  if (historyTickOpen) return false;
  historyTickOpen = true;
  queueMicrotask(() => {
    historyTickOpen = false;
  });
  return true;
};

// Immer never mutates existing state, so a snapshot can hold the current arrays as-is.
const recordPast = (
  state: { past: HistorySnapshot[]; future: HistorySnapshot[] },
  snapshot: HistorySnapshot
) => {
  state.past.push(snapshot);
  if (state.past.length > HISTORY_LIMIT) state.past.shift();
  state.future = [];
};

interface WorkflowState {
  workflowName: string;
  version: string;
  isLive: boolean;
  isRunningTest: boolean;
  searchQuery: string;
  nodes: LaylaNode[];
  edges: Edge[];
  past: HistorySnapshot[];
  future: HistorySnapshot[];
  pendingInsertEdgeId: string | null;
  selectedNodeId: string | null;

  // Toolbar actions
  setWorkflowName: (name: string) => void;
  setSearchQuery: (query: string) => void;
  setSelectedNodeId: (id: string | null) => void;
  undo: () => void;
  redo: () => void;
  runWorkflowTest: () => Promise<void>;
  deployWorkflow: () => void;

  // Canvas mutations
  onNodesChange: OnNodesChange<LaylaNode>;
  onEdgesChange: OnEdgesChange;
  onConnect: (connection: Connection) => void;
  deleteNode: (id: string) => void;
  resolveApproval: (id: string, approved: boolean) => void;

  // Node insertion
  setPendingInsertEdgeId: (edgeId: string | null) => void;
  addNodeAtPosition: (item: NodeCatalogItem, position: { x: number; y: number }) => void;
  insertNodeOnEdge: (edgeId: string, item: NodeCatalogItem) => void;
}

export const useWorkflowStore = create<WorkflowState>()(
  immer((set, get) => ({
    workflowName: 'Refund & Escalation Router',
    version: 'v2.4.1',
    isLive: true,
    isRunningTest: false,
    searchQuery: '',
    nodes: INITIAL_NODES,
    edges: INITIAL_EDGES,
    past: [],
    future: [],
    pendingInsertEdgeId: null,
    selectedNodeId: null,

    setWorkflowName: (name) =>
      set((state) => {
        state.workflowName = name;
      }),

    setSearchQuery: (query) =>
      set((state) => {
        state.searchQuery = query;
      }),

    setSelectedNodeId: (id) =>
      set((state) => {
        state.selectedNodeId = id;
      }),

    undo: () => {
      const { past, nodes, edges } = get();
      const previous = past[past.length - 1];
      if (!previous) return;
      set((state) => {
        state.past.pop();
        state.future.push({ nodes, edges });
        state.nodes = previous.nodes;
        state.edges = previous.edges;
      });
    },

    redo: () => {
      const { future, nodes, edges } = get();
      const next = future[future.length - 1];
      if (!next) return;
      set((state) => {
        state.future.pop();
        state.past.push({ nodes, edges });
        state.nodes = next.nodes;
        state.edges = next.edges;
      });
    },

    runWorkflowTest: async () => {
      if (get().isRunningTest) return;
      set((state) => {
        state.isRunningTest = true;
      });
      try {
        // Seed-graph order. Stops at the approval step, which waits for a reviewer.
        const executionOrder = ['trigger-1', 'ai-hub-1', 'router-1', 'human-1'];
        for (const nodeId of executionOrder) {
          set((state) => {
            const n = state.nodes.find((item) => item.id === nodeId);
            if (n) n.data.status = 'running';
          });
          await new Promise((r) => setTimeout(r, 450));
          set((state) => {
            const n = state.nodes.find((item) => item.id === nodeId);
            if (n) n.data.status = nodeId === 'human-1' ? 'awaiting_approval' : 'success';
          });
        }
      } finally {
        set((state) => {
          state.isRunningTest = false;
        });
      }
    },

    deployWorkflow: () =>
      set((state) => {
        const [major = 0, minor = 0, patch = 0] = state.version
          .replace(/^v/, '')
          .split('.')
          .map(Number);
        state.version = `v${major}.${minor}.${patch + 1}`;
        state.isLive = true;
      }),

    onNodesChange: (changes) => {
      const structural = changes.some((c) => c.type === 'remove' || c.type === 'add');
      const shouldRecord = structural && claimHistoryTick();
      const { nodes, edges } = get();
      set((state) => {
        if (shouldRecord) recordPast(state, { nodes, edges });
        state.nodes = applyNodeChanges(changes, state.nodes);
      });
    },

    onEdgesChange: (changes) => {
      const structural = changes.some((c) => c.type === 'remove' || c.type === 'add');
      const shouldRecord = structural && claimHistoryTick();
      const { nodes, edges } = get();
      set((state) => {
        if (shouldRecord) recordPast(state, { nodes, edges });
        state.edges = applyEdgeChanges(changes, state.edges);
      });
    },

    onConnect: (connection) => {
      // A connection without both endpoints cannot become an edge.
      if (!connection.source || !connection.target) return;
      const edge: Edge = {
        id: nextEdgeId(),
        source: connection.source,
        target: connection.target,
        sourceHandle: connection.sourceHandle,
        targetHandle: connection.targetHandle,
        type: 'laylaStep',
      };
      const { nodes, edges } = get();
      set((state) => {
        recordPast(state, { nodes, edges });
        state.edges.push(edge);
      });
    },

    deleteNode: (id) => {
      const { nodes, edges } = get();
      if (!nodes.some((n) => n.id === id)) return;
      set((state) => {
        recordPast(state, { nodes, edges });
        state.nodes = state.nodes.filter((n) => n.id !== id);
        state.edges = state.edges.filter((e) => e.source !== id && e.target !== id);
      });
    },

    resolveApproval: (id, approved) =>
      set((state) => {
        const node = state.nodes.find((n) => n.id === id);
        if (node) {
          node.data.status = approved ? 'success' : 'error';
          node.data.badgeText = approved ? 'Approved' : 'Rejected';
        }
      }),

    setPendingInsertEdgeId: (edgeId) =>
      set((state) => {
        state.pendingInsertEdgeId = edgeId;
      }),

    addNodeAtPosition: (item, position) => {
      const { nodes, edges } = get();
      const id = nextNodeId();
      set((state) => {
        recordPast(state, { nodes, edges });
        state.nodes.push({
          id,
          type: 'universal',
          position,
          data: createNodeFromTemplate(item, id),
        });
      });
    },

    insertNodeOnEdge: (edgeId, item) => {
      const { nodes, edges } = get();
      const targetEdge = edges.find((e) => e.id === edgeId);
      if (!targetEdge) return;
      const sourceNode = nodes.find((n) => n.id === targetEdge.source);
      const targetNode = nodes.find((n) => n.id === targetEdge.target);
      if (!sourceNode || !targetNode) return;

      const newId = nextNodeId();
      const newNodeData = createNodeFromTemplate(item, newId);
      const inHandle = newNodeData.inputs[0]?.id ?? 'in';
      const outHandle = newNodeData.outputs[0]?.id ?? 'out';

      // Place the new node at the midpoint, and move nodes at or right of it 180px right.
      const midX = Math.round((sourceNode.position.x + targetNode.position.x) / 2);
      const midY = Math.round((sourceNode.position.y + targetNode.position.y) / 2);

      set((state) => {
        recordPast(state, { nodes, edges });

        state.nodes.forEach((n) => {
          if (n.position.x >= midX && n.id !== sourceNode.id) {
            n.position.x += 180;
          }
        });

        state.nodes.push({
          id: newId,
          type: 'universal',
          position: { x: midX, y: midY },
          data: newNodeData,
        });

        // Replace the original wire with two segments that meet at the new node.
        state.edges = state.edges.filter((e) => e.id !== edgeId);
        state.edges.push(
          {
            id: nextEdgeId(),
            source: targetEdge.source,
            sourceHandle: targetEdge.sourceHandle,
            target: newId,
            targetHandle: inHandle,
            type: 'laylaStep',
            data: { showInsertButton: true },
          },
          {
            id: nextEdgeId(),
            source: newId,
            sourceHandle: outHandle,
            target: targetEdge.target,
            targetHandle: targetEdge.targetHandle,
            type: 'laylaStep',
            data: { ...(targetEdge.data ?? {}), showInsertButton: true },
          }
        );

        state.pendingInsertEdgeId = null;
      });
    },
  }))
);
