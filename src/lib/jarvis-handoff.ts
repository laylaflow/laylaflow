/**
 * One-shot hand-off from the Jarvis drawer to the canvas AI chat. The drawer stores what the person asked for,
 * opens the canvas, and the canvas takes it once the right workflow is open. The prompt only fills the chat
 * box: the person still presses Send, and still reviews the draft before anything is applied.
 */
export interface JarvisHandoff { projectId: string; workflowId: string; prompt: string }

let pending: JarvisHandoff | null = null

export function setJarvisHandoff(handoff: JarvisHandoff): void { pending = handoff }

/** Returns the hand-off only for the workflow that is open, and clears it. */
export function takeJarvisHandoff(projectId: string | null, workflowId: string | null): JarvisHandoff | null {
  if (!pending || !projectId || !workflowId) return null
  if (pending.projectId !== projectId || pending.workflowId !== workflowId) return null
  const taken = pending
  pending = null
  return taken
}

export function clearJarvisHandoff(): void { pending = null }

export const OPEN_JARVIS_EVENT = 'laylaflow:open-jarvis'
