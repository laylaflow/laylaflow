/**
 * Matches inbound Jarvis commands to active Jarvis trigger nodes.
 *
 * The caller must load candidate workflows using the authenticated organization
 * context and pass only workflow configurations the caller is authorized to run.
 */
import { classifyNodeSideEffect, isApprovalGuarded, type MinimalEdge, type MinimalWorkflowNode } from '@/services/workflow-side-effects'

export interface JarvisInboundEvent {
  orgId: string;
  command: string;
  channel: 'web' | 'whatsapp' | 'telegram' | 'slack' | 'cron';
  senderId: string;
  recipientId?: string;
  rawPayload?: Record<string, unknown>;
}

const SUPPORTED_JARVIS_CHANNELS = ['web', 'whatsapp'] as const

export interface JarvisTriggerConfig {
  intentDescription?: string;
  triggerKeywords?: string[];
  channels?: string[];
  requireApprovalForExternal?: boolean;
  phoneNumberId?: string;
  authorizedSenders?: string[];
}

export interface JarvisTriggerOutput {
  trigger: Record<string, unknown>;
  command: string;
  intent: string;
  entities: Record<string, unknown>;
  channel: string;
  senderId: string;
  jarvisTriggered: boolean;
}

export interface JarvisWorkflowCandidate {
  workflowId: string;
  orgId: string;
  active: boolean;
  config: JarvisTriggerConfig;
}


/** Read the canonical nested config saved by the canvas, with flat legacy fallback. */
export function readJarvisTriggerConfig(data: Record<string, unknown>): JarvisTriggerConfig {
  const source = data.config && typeof data.config === 'object' && !Array.isArray(data.config)
    ? data.config as Record<string, unknown>
    : data
  return {
    intentDescription: typeof source.intentDescription === 'string' ? source.intentDescription : '',
    triggerKeywords: Array.isArray(source.triggerKeywords)
      ? source.triggerKeywords.filter((value): value is string => typeof value === 'string').slice(0, 50)
      : [],
    channels: Array.isArray(source.channels)
      ? source.channels.filter((value): value is string => typeof value === 'string' && (SUPPORTED_JARVIS_CHANNELS as readonly string[]).includes(value))
      : [...SUPPORTED_JARVIS_CHANNELS],
    requireApprovalForExternal: source.requireApprovalForExternal !== false,
    phoneNumberId: typeof source.phoneNumberId === 'string' && /^\d{5,30}$/.test(source.phoneNumberId) ? source.phoneNumberId : '',
    authorizedSenders: Array.isArray(source.authorizedSenders)
      ? source.authorizedSenders.filter((value): value is string => typeof value === 'string' && /^\+[1-9]\d{7,14}$/.test(value)).slice(0, 100)
      : [],
  }
}


/** Fail-closed check for Jarvis's per-command external-write approval policy. */
export function inspectJarvisApprovalRequirements(
  definition: unknown,
  requireApprovalForExternal: boolean,
): { ok: boolean; unguardedNodeIds: string[] } {
  if (!requireApprovalForExternal) return { ok: true, unguardedNodeIds: [] }
  if (!definition || typeof definition !== 'object' || Array.isArray(definition)) {
    return { ok: false, unguardedNodeIds: ['invalid-definition'] }
  }
  const record = definition as Record<string, unknown>
  if (!Array.isArray(record.nodes) || !Array.isArray(record.edges)) {
    return { ok: false, unguardedNodeIds: ['invalid-definition'] }
  }
  const nodes: MinimalWorkflowNode[] = []
  const nodeIds = new Set<string>()
  for (const raw of record.nodes) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, unguardedNodeIds: ['invalid-node'] }
    }
    const node = raw as Record<string, unknown>
    if (typeof node.id !== 'string' || !node.id.trim() || nodeIds.has(node.id)
      || typeof node.type !== 'string' || !node.type.trim()
      || !node.data || typeof node.data !== 'object' || Array.isArray(node.data)) {
      return { ok: false, unguardedNodeIds: ['invalid-node'] }
    }
    nodeIds.add(node.id)
    nodes.push({ id: node.id, type: node.type, data: node.data as Record<string, unknown> })
  }
  const edges: MinimalEdge[] = []
  const edgeIds = new Set<string>()
  for (const raw of record.edges) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, unguardedNodeIds: ['invalid-edge'] }
    }
    const edge = raw as Record<string, unknown>
    if (typeof edge.id !== 'string' || !edge.id.trim() || edgeIds.has(edge.id)
      || typeof edge.source !== 'string' || !nodeIds.has(edge.source)
      || typeof edge.target !== 'string' || !nodeIds.has(edge.target)
      || (edge.sourceHandle !== undefined && typeof edge.sourceHandle !== 'string')) {
      return { ok: false, unguardedNodeIds: ['invalid-edge'] }
    }
    edgeIds.add(edge.id)
    edges.push({ id: edge.id, source: edge.source, target: edge.target,
      ...(typeof edge.sourceHandle === 'string' ? { sourceHandle: edge.sourceHandle } : {}) })
  }
  const unguardedNodeIds = nodes
    .filter(node => {
      const effect = classifyNodeSideEffect(node)
      return effect.requiresApproval && !isApprovalGuarded(nodes, edges, node.id)
    })
    .map(node => node.id)
  return { ok: unguardedNodeIds.length === 0, unguardedNodeIds }
}

export interface JarvisWorkflowMatch {
  workflowId: string;
  score: number;
  matchedKeyword?: string;
  output: JarvisTriggerOutput;
}

export function matchJarvisTriggerNode(
  event: JarvisInboundEvent,
  config: JarvisTriggerConfig
): { matched: boolean; score: number; matchedKeyword?: string } {
  const allowedChannels = config.channels ?? [...SUPPORTED_JARVIS_CHANNELS];
  if (!allowedChannels.includes(event.channel)) {
    return { matched: false, score: 0 };
  }

  if (event.channel === 'whatsapp') {
    if (!config.phoneNumberId || config.phoneNumberId !== event.recipientId) return { matched: false, score: 0 };
    if (!config.authorizedSenders?.includes(event.senderId)) return { matched: false, score: 0 };
  }

  const normalizedCmd = event.command.toLowerCase().trim();
  if (!normalizedCmd) return { matched: false, score: 0 };

  const keywords = (config.triggerKeywords ?? [])
    .map((keyword) => keyword.toLowerCase().trim())
    .filter(Boolean);

  for (const keyword of keywords) {
    if (normalizedCmd.includes(keyword)) {
      return { matched: true, score: 0.95, matchedKeyword: keyword };
    }
  }

  const description = (config.intentDescription ?? '').toLowerCase().trim();
  if (description) {
    const tokens = description.split(/\W+/).filter((token) => token.length > 3);
    const hits = tokens.filter((token) => normalizedCmd.includes(token));
    if (hits.length > 0) {
      return { matched: true, score: Math.min(0.9, 0.5 + hits.length * 0.15) };
    }
  }

  return { matched: false, score: 0 };
}

export function buildJarvisTriggerOutput(
  event: JarvisInboundEvent,
  matchedIntent: string,
  extractedEntities: Record<string, unknown> = {}
): JarvisTriggerOutput {
  return {
    trigger: {
      ...(event.rawPayload ?? {}),
      event: 'jarvis_command',
    },
    command: event.command,
    intent: matchedIntent,
    entities: extractedEntities,
    channel: event.channel,
    senderId: event.senderId,
    jarvisTriggered: true,
  };
}

/**
 * Restricts matching to active workflows belonging to the event's organization.
 * Persistence lookup and execution remain the responsibility of the inbound
 * channel handler; this function never accepts a cross-organization candidate.
 */
export function routeJarvisCommandToWorkflows(
  event: JarvisInboundEvent,
  candidates: JarvisWorkflowCandidate[]
): JarvisWorkflowMatch[] {
  return candidates.flatMap((candidate) => {
    if (!candidate.active || candidate.orgId !== event.orgId) return [];

    const match = matchJarvisTriggerNode(event, candidate.config);
    if (!match.matched) return [];

    return [{
      workflowId: candidate.workflowId,
      score: match.score,
      matchedKeyword: match.matchedKeyword,
      output: buildJarvisTriggerOutput(
        event,
        candidate.config.intentDescription?.trim() || match.matchedKeyword || event.command
      ),
    }];
  });
}
