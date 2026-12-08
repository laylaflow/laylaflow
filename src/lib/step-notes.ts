/** A short free-text note on a step ("why this step exists"). Shown on the canvas card and never sent anywhere. */
export const STEP_NOTE_MAX = 300

export function readStepNote(data: Record<string, unknown> | undefined): string {
  const note = data?.note
  return typeof note === 'string' ? note.trim().slice(0, STEP_NOTE_MAX) : ''
}

/**
 * The definition the engine runs: notes removed, so text in a note (even one that looks like a
 * {{ template }}) can never be resolved, fail a run, or reach a provider.
 */
export function stripStepNotes<T extends { nodes: Array<{ data: Record<string, unknown> }> }>(definition: T): T {
  if (!definition.nodes.some(node => node.data && 'note' in node.data)) return definition
  return {
    ...definition,
    nodes: definition.nodes.map(node => {
      if (!node.data || !('note' in node.data)) return node
      const { note: _note, ...data } = node.data
      return { ...node, data }
    }),
  }
}
