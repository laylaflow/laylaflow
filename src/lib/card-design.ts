/** Neutral canvas node geometry shared by the renderer and auto-layout. The visual design is intentionally absent. */

/** Width of a step card, shared by rendering and auto-layout. */
export const STEP_CARD_WIDTH = 260
/** Minimum node footprint used by canvas auto-layout. */
export const STEP_CARD_MIN_HEIGHT = 72
/** Vertical room each output port needs on the right edge when a step has several. */
export const OUTPUT_PORT_PITCH = 20
/** A plug-in card (Chat Model, Memory, Tool) that hangs under an AI Agent. */
export const SUB_CARD_SIZE = { width: 168, height: 52 } as const
/** Room under an AI Agent for its plug-in ports. */
export const PLUG_PORT_STRIP = 24

/** Height of the header part of a card (icon, name, status, summary), where the input and output ports sit. */
export function stepHeaderHeight(outputCount: number): number {
  // Up to three outputs share the standard header, so a three-way split lines up with the steps around it.
  return Math.max(STEP_CARD_MIN_HEIGHT, outputCount * OUTPUT_PORT_PITCH + 16)
}

export function stepCardHeight(outputCount: number): number {
  return stepHeaderHeight(outputCount)
}

/** Steps that finish a workflow: drawn as the End card, with no output and no setting box. */
export function isEndStep(type: string): boolean {
  return END_TYPES.has(type)
}

/** How many outputs a step shows on its right edge (the plain single output counts as one). */
export function outputCountFor(type: string, data: Record<string, unknown> | undefined, withErrorPort: boolean): number {
  const base = type === 'condition' || type === 'human_approval' ? 2
    : type === 'router' ? routerRoutes(data).length
      : 1
  return base + (withErrorPort ? 1 : 0)
}

export function routerRoutes(data: Record<string, unknown> | undefined): string[] {
  return String(data?.routes || 'primary,secondary').split(',').map(route => route.trim()).filter(Boolean).slice(0, 8)
}

const END_TYPES = new Set(['end', 'end_node', 'respond_to_webhook'])

/** How far below a card's top its input and output ports sit: the middle of its header. */
export function stepAnchor(type: string, data: Record<string, unknown> | undefined, withErrorPort = false): number {
  if (type === 'chat_model' || type === 'memory' || type === 'tool') return SUB_CARD_SIZE.height / 2
  return stepHeaderHeight(isEndStep(type) ? 1 : outputCountFor(type, data, withErrorPort)) / 2
}

export function estimatedCardSize(node: { type: string; data?: Record<string, unknown> }, withErrorPort = false): { width: number; height: number } {
  if (node.type === 'chat_model' || node.type === 'memory' || node.type === 'tool') return { width: SUB_CARD_SIZE.width, height: SUB_CARD_SIZE.height }
  return { width: STEP_CARD_WIDTH, height: stepCardHeight(isEndStep(node.type) ? 1 : outputCountFor(node.type, node.data, withErrorPort)) }
}
