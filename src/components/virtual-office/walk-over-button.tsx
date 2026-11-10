'use client'

/**
 * "Walk Over" Co-editing Shortcut — the Join their workflow button.
 *
 * Differentiator vs n8n / Make / Zapier / Workato / Tray / ActivePieces /
 * Retool: none of those have a spatial team surface at all. FlowPilot's
 * Virtual Office is already unique (Commit ff7d6f3 health, dad6289
 * activity, b0ef9de mini-map). This commit closes the loop: click
 * another person's desk → "Join their workflow" → opens their assigned
 * workflow canvas. Combined with Commit 6's CoEditingOverlay, your
 * cursor will sync with anyone else who has that workflow open, turning
 * the spatial team surface into a real collaboration hub.
 *
 * Strictly additive: a self-contained button component the existing
 * virtual-office-page.tsx renders inside each desk <article>. Calls
 * the existing selectWorkflow + navigate store actions (same path the
 * "Open workflow" button uses). No existing code is modified.
 *
 * Why a separate button instead of changing the existing "Open
 * workflow" button:
 *  - The existing button is plain "open this workflow in the canvas".
 *  - The new button is explicit "join the live co-editing session on
 *    this workflow" — surfaces a toast about cursor sharing and is
 *    visually distinct (Users icon + violet accent).
 *
 * Both buttons coexist on each desk card. Users who just want to look
 * at the workflow can use Open; users who want to collaborate live can
 * use Join.
 */

import { Users } from 'lucide-react'
import { useAppStore } from '@/lib/store'
import { toast } from 'sonner'

export interface WalkOverButtonProps {
  /** The workflow id assigned to this desk, or null. */
  assignedWorkflowId: string | null
  /** The display name of the desk's owner (for the toast). */
  ownerName: string
  /** Whether the current user is looking at their own desk. When true,
   *  we render a slightly different label ("Open my workflow and
   *  invite collaborators") since the user is the host. */
  isSelf: boolean
}

/**
 * Pure handler logic — extracted so the click behavior can be unit-
 * tested without rendering the component. Returns the toast that
 * should be shown, or null when nothing should happen (no assignment).
 *
 * @returns the toast {message, description} to surface, or null. The
 *          caller is responsible for actually calling selectWorkflow +
 *          navigate + toast — this function only computes what should
 *          happen, not the side effects.
 */
export function computeWalkOverAction(
  assignedWorkflowId: string | null,
  ownerName: string,
  isSelf: boolean,
): { toast: { message: string; description: string }; shouldNavigate: true; workflowId: string } | { toast: { message: string; description?: string }; shouldNavigate: false; workflowId: null } {
  if (!assignedWorkflowId) {
    return {
      toast: {
        message: 'No workflow assigned',
        description: `${ownerName} has not assigned a workflow to this desk yet.`,
      },
      shouldNavigate: false,
      workflowId: null,
    }
  }
  if (isSelf) {
    return {
      toast: {
        message: 'Opened your workflow canvas',
        description: 'Anyone else who opens this workflow will see your cursor in real time.',
      },
      shouldNavigate: true,
      workflowId: assignedWorkflowId,
    }
  }
  return {
    toast: {
      message: `Joining ${ownerName}'s workflow`,
      description: 'Your cursor will sync with anyone else who has this workflow open.',
    },
    shouldNavigate: true,
    workflowId: assignedWorkflowId,
  }
}

export function WalkOverButton({ assignedWorkflowId, ownerName, isSelf }: WalkOverButtonProps) {
  const selectWorkflow = useAppStore(s => s.selectWorkflow)
  const navigate = useAppStore(s => s.navigate)

  const handleJoin = () => {
    const action = computeWalkOverAction(assignedWorkflowId, ownerName, isSelf)
    if (action.shouldNavigate && action.workflowId) {
      selectWorkflow(action.workflowId)
      navigate('canvas')
      toast.success(action.toast.message, { description: action.toast.description })
    } else {
      toast.message(action.toast.message, { description: action.toast.description })
    }
  }

  return (
    <button
      type="button"
      onClick={handleJoin}
      disabled={!assignedWorkflowId}
      title={
        !assignedWorkflowId
          ? 'No workflow assigned to this desk'
          : isSelf
            ? 'Open your workflow and invite live collaborators'
            : `Walk over to ${ownerName}'s desk and join their workflow live`
      }
      className="mt-1 flex items-center justify-center gap-1 rounded-md bg-violet-600 px-2 py-1.5 text-[10px] font-medium text-white hover:bg-violet-700 disabled:cursor-not-allowed disabled:opacity-40 transition-colors"
      data-testid="walk-over-button"
    >
      <Users className="h-3 w-3" />
      {isSelf ? 'Open + invite' : 'Join live'}
    </button>
  )
}
