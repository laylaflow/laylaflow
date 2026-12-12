/**
 * Matches inbound Jarvis commands to active Jarvis trigger nodes.
 *
 * The caller must load candidate workflows using the authenticated organization
 * context and pass only workflow configurations the caller is authorized to run.
 */
export interface JarvisInboundEvent {
  orgId: string;
  command: string;
  channel: 'web' | 'whatsapp' | 'telegram' | 'slack' | 'cron';
  senderId: string;
  rawPayload?: Record<string, unknown>;
}

export interface JarvisTriggerConfig {
  intentDescription?: string;
  triggerKeywords?: string[];
  channels?: string[];
  requireApprovalForExternal?: boolean;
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
  const allowedChannels = config.channels ?? ['web', 'whatsapp', 'telegram', 'slack'];
  if (allowedChannels.length > 0 && !allowedChannels.includes(event.channel)) {
    return { matched: false, score: 0 };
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
      event: 'jarvis_command',
      receivedAt: new Date().toISOString(),
    },
    command: event.command,
    intent: matchedIntent,
    entities: Object.keys(extractedEntities).length ? extractedEntities : (event.rawPayload?.entities && typeof event.rawPayload.entities === 'object' && !Array.isArray(event.rawPayload.entities) ? event.rawPayload.entities as Record<string, unknown> : {}),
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
