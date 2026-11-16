/**
 * Data pinning control — a pin/unpin button shown in the inline editor
 * when a node is selected. Lets the user pin the last execution output
 * of that node, or unpin it.
 *
 * Strictly additive: rendered alongside the inline editor. No existing
 * UI is modified.
 */

import { useState, useCallback } from 'react'
import { useAppStore } from '@/lib/store'
import { hasPinnedOutput, pinNodeOutput, unpinNodeOutput, MAX_PINNED_DATA_BYTES } from '@/lib/data-pinning'
import { Pin, PinOff, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'

export function DataPinningButton({ nodeId }: { nodeId: string }) {
  const workflowDefinition = useAppStore(s => s.workflowDefinition)
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const [fetching, setFetching] = useState(false)

  const node = workflowDefinition.nodes.find(n => n.id === nodeId)
  if (!node) return null

  const isPinned = hasPinnedOutput(node.data)

  const handlePin = useCallback(async () => {
    setFetching(true)
    try {
      // Fetch the last execution output for this node.
      const execs = useAppStore.getState().nodeExecutions
      const allExecs = Object.values(execs).flat()
      const lastNodeExec = allExecs
        .filter(e => e.nodeId === nodeId && e.status === 'success')
        .sort((a, b) => (b.finishedAt ?? '').localeCompare(a.finishedAt ?? ''))[0]

      if (!lastNodeExec) {
        toast.error('No execution output to pin', {
          description: 'Run the workflow first, then pin the output of this node.',
        })
        return
      }

      const output = lastNodeExec.output
      const result = pinNodeOutput(node.data, output)
      if (result.error) {
        toast.error('Could not pin data', { description: result.error })
        return
      }

      updateNodeData(nodeId, result.data)
      toast.success('Data pinned', {
        description: 'Test runs will use this data instead of calling the API.',
      })
    } catch {
      toast.error('Could not pin data')
    } finally {
      setFetching(false)
    }
  }, [node, nodeId, updateNodeData])

  const handleUnpin = useCallback(() => {
    const newData = unpinNodeOutput(node.data)
    updateNodeData(nodeId, newData)
    toast.info('Data unpinned', {
      description: 'Test runs will call the API normally.',
    })
  }, [node, nodeId, updateNodeData])

  return (
    <button
      type="button"
      onClick={() => void (isPinned ? handleUnpin() : handlePin())}
      disabled={fetching}
      title={
        isPinned
          ? 'Unpin data — test runs will call the API normally'
          : 'Pin data — freeze this node\'s output for testing without API calls'
      }
      className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10px] font-medium transition-colors ${
        isPinned
          ? 'bg-indigo-100 text-indigo-700 hover:bg-indigo-200'
          : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
      }`}
    >
      {fetching ? <Loader2 className="h-3 w-3 animate-spin" /> : isPinned ? <PinOff className="h-3 w-3" /> : <Pin className="h-3 w-3" />}
      {isPinned ? 'Unpin' : 'Pin data'}
    </button>
  )
}
