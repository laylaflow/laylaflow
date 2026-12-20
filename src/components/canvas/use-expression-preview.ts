'use client'

import { useEffect, useMemo, useState } from 'react'
import { api } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'
import { latestStepRecord } from '@/lib/node-last-run'
import { buildPreviewContext, type PreviewVariable } from '@/services/expression-preview'

let variablesRequest: Promise<PreviewVariable[]> | null = null

/** The organization's variables for previews, fetched once per page. Secrets come back masked. */
function loadPreviewVariables(): Promise<PreviewVariable[]> {
  if (!variablesRequest) {
    variablesRequest = api.get<{ variables?: PreviewVariable[] }>('/api/v1/variables').then(response => {
      if (response.success && response.data) return response.data.variables ?? []
      throw new Error('variables unavailable')
    }).catch(() => {
      variablesRequest = null
      return []
    })
  }
  return variablesRequest
}

/**
 * The context a field's live preview resolves against. Only computed for fields
 * that contain an expression, so plain fields make no requests.
 */
export function useExpressionPreviewContext(nodeId: string, enabled: boolean): Record<string, unknown> | null {
  const definition = useAppStore(s => s.workflowDefinition)
  const workflowId = useAppStore(s => s.selectedWorkflowId)
  const executions = useAppStore(s => s.executions)
  const nodeExecutions = useAppStore(s => s.nodeExecutions)
  const fetchNodeExecutions = useAppStore(s => s.fetchNodeExecutions)
  const latest = enabled && workflowId ? executions.find(item => item.workflowId === workflowId) : undefined
  const latestRecords = latest ? nodeExecutions[latest.id] : undefined

  const [variables, setVariables] = useState<PreviewVariable[]>([])

  useEffect(() => {
    if (!enabled) return
    let active = true
    void loadPreviewVariables().then(list => { if (active) setVariables(list) })
    return () => { active = false }
  }, [enabled])

  useEffect(() => {
    if (enabled && latest && !latestRecords) void fetchNodeExecutions(latest.id)
  }, [enabled, latest, latestRecords, fetchNodeExecutions])

  return useMemo(() => {
    if (!enabled) return null
    const outputs: Record<string, Record<string, unknown>> = {}
    for (const node of definition.nodes) {
      if (node.id === nodeId) continue
      const record = latestStepRecord(latestRecords, node.id)
      if (record && record.status === 'success' && record.output && typeof record.output === 'object') {
        outputs[node.id] = record.output
      }
    }
    return buildPreviewContext({ definition, nodeId, outputs, variables })
  }, [enabled, definition, nodeId, latestRecords, variables])
}
