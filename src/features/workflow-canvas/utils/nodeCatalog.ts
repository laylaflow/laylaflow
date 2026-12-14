import type { LaylaNodeVariant, NodePort, UniversalNodeData } from '../types/workflow-node';

export interface NodeCatalogItem {
  templateId: string;
  categoryLabel: 'Triggers' | 'AI Architecture' | 'Flow & Branching' | 'Data & Execution';
  variant: LaylaNodeVariant;
  title: string;
  subtitle: string;
  iconKey: string;
  accentColor?: UniversalNodeData['accentColor'];
  badgeText?: string;
  inputs: NodePort[];
  outputs: NodePort[];
  subPorts?: NodePort[];
  defaultConfig?: Record<string, unknown>;
}

export const NODE_CATALOG: NodeCatalogItem[] = [
  {
    templateId: 'core-webhook-trigger',
    categoryLabel: 'Triggers',
    variant: 'trigger',
    title: 'Webhook Trigger',
    subtitle: 'HTTP Event Listener',
    iconKey: 'webhook',
    accentColor: 'emerald',
    badgeText: 'POST',
    inputs: [],
    outputs: [{ id: 'out', label: 'Payload', dataType: 'json' }],
  },
  {
    templateId: 'core-cron-trigger',
    categoryLabel: 'Triggers',
    variant: 'trigger',
    title: 'Schedule Trigger',
    subtitle: 'Cron Interval',
    iconKey: 'clock',
    accentColor: 'emerald',
    badgeText: 'CRON',
    inputs: [],
    outputs: [{ id: 'out', label: 'Tick', dataType: 'trigger' }],
  },
  {
    templateId: 'core-chat-trigger',
    categoryLabel: 'Triggers',
    variant: 'trigger',
    title: 'Chat Message Trigger',
    subtitle: 'User Prompt Input',
    iconKey: 'chat',
    accentColor: 'emerald',
    badgeText: 'STREAM',
    inputs: [],
    outputs: [{ id: 'out', label: 'Message', dataType: 'json' }],
  },
  {
    templateId: 'jarvis_trigger',
    categoryLabel: 'Triggers',
    variant: 'trigger',
    title: 'Jarvis Trigger',
    subtitle: 'Voice, Chat & Multi-Agent Wake',
    iconKey: 'ai',
    accentColor: 'emerald',
    badgeText: 'JARVIS',
    inputs: [],
    outputs: [{ id: 'out', label: 'Command', dataType: 'json' }],
    defaultConfig: {
      intentDescription: '',
      triggerKeywords: [],
      channels: ['web', 'whatsapp', 'telegram', 'slack'],
      requireApprovalForExternal: true,
      phoneNumberId: '',
      authorizedSenders: [],
    },
  },
  {
    templateId: 'core-ai-agent',
    categoryLabel: 'AI Architecture',
    variant: 'ai_hub',
    title: 'AI Agent Orchestrator',
    subtitle: 'Autonomous Reasoning',
    iconKey: 'ai',
    badgeText: 'ReAct Agent',
    inputs: [{ id: 'in', dataType: 'json' }],
    outputs: [{ id: 'out', dataType: 'json' }],
    subPorts: [
      { id: 'sp-model', label: 'Model', dataType: 'subnode' },
      { id: 'sp-memory', label: 'Memory', dataType: 'subnode' },
      { id: 'sp-tools', label: 'Tools', dataType: 'subnode' },
      { id: 'sp-parser', label: 'Parser', dataType: 'subnode' },
    ],
  },
  {
    templateId: 'core-llm-model',
    categoryLabel: 'AI Architecture',
    variant: 'satellite',
    title: 'LLM Model',
    subtitle: 'Chat Completion',
    iconKey: 'model',
    inputs: [{ id: 'in', dataType: 'subnode' }],
    outputs: [],
  },
  {
    templateId: 'core-memory',
    categoryLabel: 'AI Architecture',
    variant: 'satellite',
    title: 'Context Memory',
    subtitle: 'Window / Vector',
    iconKey: 'memory',
    inputs: [{ id: 'in', dataType: 'subnode' }],
    outputs: [],
  },
  {
    templateId: 'core-agent-tool',
    categoryLabel: 'AI Architecture',
    variant: 'satellite',
    title: 'Agent Tool / MCP',
    subtitle: 'Function Call',
    iconKey: 'tool',
    inputs: [{ id: 'in', dataType: 'subnode' }],
    outputs: [],
  },
  {
    templateId: 'core-output-parser',
    categoryLabel: 'AI Architecture',
    variant: 'satellite',
    title: 'Output Parser',
    subtitle: 'Strict JSON Schema',
    iconKey: 'parser',
    inputs: [{ id: 'in', dataType: 'subnode' }],
    outputs: [],
  },
  {
    templateId: 'core-if-else',
    categoryLabel: 'Flow & Branching',
    variant: 'router',
    title: 'If / Else Condition',
    subtitle: 'Boolean Split',
    iconKey: 'router',
    inputs: [{ id: 'in', dataType: 'json' }],
    outputs: [
      { id: 'true', label: 'True', dataType: 'json' },
      { id: 'false', label: 'False', dataType: 'json' },
    ],
    defaultConfig: { expression: 'IF confidence >= 0.90' },
  },
  {
    templateId: 'core-switch',
    categoryLabel: 'Flow & Branching',
    variant: 'router',
    title: 'Multi-Branch Switch',
    subtitle: 'N-Way Router',
    iconKey: 'switch',
    inputs: [{ id: 'in', dataType: 'json' }],
    outputs: [
      { id: 'case_1', label: 'Case 1', dataType: 'json' },
      { id: 'case_2', label: 'Case 2', dataType: 'json' },
      { id: 'fallback', label: 'Fallback', dataType: 'json' },
    ],
    defaultConfig: { expression: 'SWITCH payload.intent' },
  },
  {
    templateId: 'core-for-each',
    categoryLabel: 'Flow & Branching',
    variant: 'router',
    title: 'For-Each Iterator',
    subtitle: 'Split In Batches',
    iconKey: 'loop',
    inputs: [{ id: 'in', dataType: 'json' }],
    outputs: [
      { id: 'loop', label: 'Each Item', dataType: 'json' },
      { id: 'done', label: 'Done', dataType: 'json' },
    ],
    defaultConfig: { expression: 'FOR EACH item IN items' },
  },
  {
    templateId: 'core-merge',
    categoryLabel: 'Flow & Branching',
    variant: 'action',
    title: 'Merge / Join',
    subtitle: 'Wait All Branches',
    iconKey: 'merge',
    inputs: [
      { id: 'in_1', label: 'Branch 1', dataType: 'json' },
      { id: 'in_2', label: 'Branch 2', dataType: 'json' },
    ],
    outputs: [{ id: 'out', label: 'Merged', dataType: 'json' }],
  },
  {
    templateId: 'core-human-approval',
    categoryLabel: 'Flow & Branching',
    variant: 'human_approval',
    title: 'Human-in-the-Loop',
    subtitle: 'Approval Gate',
    iconKey: 'human',
    badgeText: 'SLA: 15m',
    inputs: [{ id: 'in', dataType: 'json' }],
    outputs: [
      { id: 'approved', label: 'Approved', dataType: 'json' },
      { id: 'rejected', label: 'Rejected', dataType: 'json' },
    ],
    defaultConfig: { reviewer: 'Ops Reviewer' },
  },
  {
    templateId: 'core-code-transform',
    categoryLabel: 'Data & Execution',
    variant: 'action',
    title: 'Code / Transform',
    subtitle: 'JS / JSON Mapper',
    iconKey: 'code',
    inputs: [{ id: 'in', dataType: 'json' }],
    outputs: [
      { id: 'out', label: 'Result', dataType: 'json' },
      { id: 'error', label: 'On Error', dataType: 'json' },
    ],
  },
  {
    templateId: 'core-http-request',
    categoryLabel: 'Data & Execution',
    variant: 'action',
    title: 'HTTP Request',
    subtitle: 'REST / GraphQL Call',
    iconKey: 'globe',
    inputs: [{ id: 'in', dataType: 'json' }],
    outputs: [
      { id: 'out', label: '2xx OK', dataType: 'json' },
      { id: 'error', label: 'Error', dataType: 'json' },
    ],
  },
  {
    templateId: 'core-subworkflow',
    categoryLabel: 'Data & Execution',
    variant: 'action',
    title: 'Execute Sub-Workflow',
    subtitle: 'Nested Pipeline',
    iconKey: 'subworkflow',
    inputs: [{ id: 'in', dataType: 'json' }],
    outputs: [{ id: 'out', label: 'Output', dataType: 'json' }],
  },
];

export function createNodeFromTemplate(
  item: NodeCatalogItem,
  id: string
): UniversalNodeData {
  return {
    id,
    variant: item.variant,
    title: item.title,
    subtitle: item.subtitle,
    iconKey: item.iconKey,
    status: item.variant === 'human_approval' ? 'awaiting_approval' : 'idle',
    badgeText: item.badgeText,
    accentColor: item.accentColor,
    inputs: item.inputs.map((port) => ({ ...port })),
    outputs: item.outputs.map((port) => ({ ...port })),
    subPorts: item.subPorts?.map((port) => ({ ...port })),
    config: { ...(item.defaultConfig ?? {}) },
  };
}
