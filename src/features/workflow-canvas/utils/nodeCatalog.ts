import { LaylaNodeVariant, UniversalNodeData } from '../types/workflow-node';

export interface NodeCatalogItem {
  templateId: string;
  categoryLabel: 'Triggers' | 'AI & Agents' | 'Logic' | 'Actions';
  variant: LaylaNodeVariant;
  title: string;
  subtitle: string;
  iconKey: string;
  accentColor?: UniversalNodeData['accentColor'];
  badgeText?: string;
}

export const NODE_CATALOG: NodeCatalogItem[] = [
  {
    templateId: 'tpl-webhook',
    categoryLabel: 'Triggers',
    variant: 'trigger',
    title: 'Webhook Trigger',
    subtitle: 'POST /v1/events',
    iconKey: 'webhook',
    accentColor: 'emerald',
    badgeText: 'READY',
  },
  {
    templateId: 'tpl-ai-hub',
    categoryLabel: 'AI & Agents',
    variant: 'ai_hub',
    title: 'AI Orchestrator Hub',
    subtitle: 'Claude 3.7 Sonnet',
    iconKey: 'ai',
    badgeText: 'Agent',
  },
  {
    templateId: 'tpl-sat-model',
    categoryLabel: 'AI & Agents',
    variant: 'satellite',
    title: 'LLM Model',
    subtitle: 'Provider',
    iconKey: 'model',
  },
  {
    templateId: 'tpl-sat-memory',
    categoryLabel: 'AI & Agents',
    variant: 'satellite',
    title: 'Vector Memory',
    subtitle: 'Context Store',
    iconKey: 'memory',
  },
  {
    templateId: 'tpl-router',
    categoryLabel: 'Logic',
    variant: 'router',
    title: 'Confidence Router',
    subtitle: 'Threshold Branch',
    iconKey: 'router',
  },
  {
    templateId: 'tpl-human',
    categoryLabel: 'Logic',
    variant: 'human_approval',
    title: 'Human-in-the-Loop',
    subtitle: 'Manual Review',
    iconKey: 'human',
    badgeText: 'SLA: 15m',
  },
  {
    templateId: 'tpl-crm',
    categoryLabel: 'Actions',
    variant: 'action',
    title: 'Update CRM',
    subtitle: 'Sync Record',
    iconKey: 'crm',
  },
  {
    templateId: 'tpl-slack',
    categoryLabel: 'Actions',
    variant: 'action',
    title: 'Slack Escalation',
    subtitle: 'Post Channel Alert',
    iconKey: 'slack',
  },
];

export function createNodeFromTemplate(
  item: NodeCatalogItem,
  id: string
): UniversalNodeData {
  if (item.variant === 'trigger') {
    return {
      id,
      variant: 'trigger',
      title: item.title,
      subtitle: item.subtitle,
      iconKey: item.iconKey,
      status: 'idle',
      badgeText: item.badgeText,
      accentColor: item.accentColor ?? 'emerald',
      inputs: [],
      outputs: [{ id: 'out', dataType: 'json' }],
      config: {},
    };
  }

  if (item.variant === 'ai_hub') {
    return {
      id,
      variant: 'ai_hub',
      title: item.title,
      subtitle: item.subtitle,
      iconKey: item.iconKey,
      status: 'idle',
      badgeText: item.badgeText,
      inputs: [{ id: 'in', dataType: 'json' }],
      outputs: [{ id: 'out', dataType: 'json' }],
      subPorts: [
        { id: 'sp-model', label: 'Model', dataType: 'subnode' },
        { id: 'sp-memory', label: 'Memory', dataType: 'subnode' },
        { id: 'sp-tools', label: 'Tools', dataType: 'subnode' },
      ],
      config: {},
    };
  }

  if (item.variant === 'satellite') {
    return {
      id,
      variant: 'satellite',
      title: item.title,
      iconKey: item.iconKey,
      status: 'idle',
      inputs: [{ id: 'in', dataType: 'subnode' }],
      outputs: [],
      config: {},
    };
  }

  if (item.variant === 'router') {
    return {
      id,
      variant: 'router',
      title: item.title,
      subtitle: item.subtitle,
      iconKey: item.iconKey,
      status: 'idle',
      inputs: [{ id: 'in', dataType: 'json' }],
      outputs: [
        { id: 'auto', dataType: 'json' },
        { id: 'review', dataType: 'json' },
      ],
      config: { expression: 'IF confidence >= 0.90' },
    };
  }

  if (item.variant === 'human_approval') {
    return {
      id,
      variant: 'human_approval',
      title: item.title,
      subtitle: item.subtitle,
      iconKey: item.iconKey,
      status: 'awaiting_approval',
      badgeText: item.badgeText,
      inputs: [{ id: 'in', dataType: 'json' }],
      outputs: [
        { id: 'approved', dataType: 'json' },
        { id: 'rejected', dataType: 'json' },
      ],
      config: { reviewer: 'Ops On-Call' },
    };
  }

  return {
    id,
    variant: 'action',
    title: item.title,
    subtitle: item.subtitle,
    iconKey: item.iconKey,
    status: 'idle',
    inputs: [{ id: 'in', dataType: 'json' }],
    outputs: [{ id: 'out', dataType: 'json' }],
    config: {},
  };
}
