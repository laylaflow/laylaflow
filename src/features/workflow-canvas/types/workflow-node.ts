export type NodeExecutionStatus = 'idle' | 'queued' | 'running' | 'success' | 'error' | 'awaiting_approval';

export type LaylaNodeVariant =
  | 'trigger'
  | 'action'
  | 'ai_hub'
  | 'satellite'
  | 'router'
  | 'human_approval';

export type PortDataType = 'any' | 'json' | 'string' | 'boolean' | 'trigger' | 'subnode';

export interface NodePort {
  id: string;
  label?: string;
  dataType: PortDataType;
  connected?: boolean;
}

// Extends Record<string, unknown> so React Flow accepts it as node data.
export interface UniversalNodeData<TConfig = Record<string, unknown>>
  extends Record<string, unknown> {
  id: string;
  variant: LaylaNodeVariant;
  title: string;
  subtitle?: string;
  iconKey: string;
  status: NodeExecutionStatus;
  badgeText?: string; // e.g. "200 OK", "98% Confidence", "SLA: 08:42"
  accentColor?: 'emerald' | 'indigo' | 'amber' | 'orange' | 'slate';
  inputs: NodePort[];
  outputs: NodePort[];
  subPorts?: NodePort[]; // Bottom ports for AI Hub (Model, Memory, Tools)
  config: TConfig;
}
