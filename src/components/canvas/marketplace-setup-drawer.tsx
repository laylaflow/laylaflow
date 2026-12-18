'use client'

// Marketplace setup checklist drawer (canvas). A workflow installed from the
// marketplace carries its setup requirements in settings.marketplace; this
// drawer shows "Setup Required (X of Y Connected)" live — every credential
// node still lacking a binding, every secret variable still empty — and the
// publish button stays server-blocked until the credentials are bound.
import { useEffect, useMemo, useState } from 'react'
import { api } from '@/lib/api-client'
import { useAppStore } from '@/lib/store'
import { ListChecks, CircleDashed, CheckCircle2, Loader2 } from 'lucide-react'

interface RequiredCredential { nodeRef: string; nodeType?: string; provider?: string; label?: string }
interface RequiredVariable { name: string; isSecret?: boolean }
interface MarketplaceSettings {
  slug?: string
  requiredCredentials?: RequiredCredential[]
  requiredVariables?: RequiredVariable[]
  requiredDataStores?: Array<{ name: string }>
}

interface WorkflowDetail {
  settings?: { marketplace?: MarketplaceSettings }
  definition?: { nodes?: Array<{ id?: string; data?: Record<string, unknown> }>; variables?: Array<{ name?: string; defaultValue?: unknown }> }
}

export function MarketplaceSetupDrawer() {
  const workflowId = useAppStore(s => s.selectedWorkflowId)
  const [detail, setDetail] = useState<WorkflowDetail | null>(null)
  const [loading, setLoading] = useState(false)
  const [collapsed, setCollapsed] = useState(false)

  useEffect(() => {
    if (!workflowId) return
    let active = true
    const timer = setTimeout(() => {
      if (!active) return
      setLoading(true)
      api.get<WorkflowDetail>(`/api/v1/workflows/${encodeURIComponent(workflowId)}`)
        .then(response => { if (active) setDetail(response.success && response.data ? response.data : null) })
        .catch(() => { if (active) setDetail(null) })
        .finally(() => { if (active) setLoading(false) })
    }, 350)
    return () => { active = false; clearTimeout(timer) }
  }, [workflowId])

  const items = useMemo(() => {
    const setup = detail?.settings?.marketplace
    if (!setup) return []
    const nodes = detail?.definition?.nodes ?? []
    const definitionVariables = detail?.definition?.variables ?? []
    const credentialItems = (setup.requiredCredentials ?? []).map(required => {
      const node = nodes.find(n => typeof n.id === 'string' && n.id === required.nodeRef)
      const data = node?.data ?? {}
      const connected = Boolean(data.credentialId ?? data.credential_id ?? data.vaultRef ?? data.vault_ref)
      return {
        kind: 'credential' as const,
        ref: required.nodeRef,
        label: required.label || `Connect ${required.provider ?? 'a credential'}`,
        connected,
      }
    })
    const variableItems = (setup.requiredVariables ?? []).filter(v => v.isSecret).map(variable => {
      const value = definitionVariables.find(v => typeof v.name === 'string' && v.name === variable.name)?.defaultValue
      const connected = typeof value === 'string' && value.trim() !== ''
      return {
        kind: 'variable' as const,
        ref: variable.name,
        label: `Set the ${variable.name} variable${variable.isSecret ? ' (secret)' : ''}`,
        connected,
      }
    })
    return [...credentialItems, ...variableItems]
  }, [detail])

  const setup = detail?.settings?.marketplace
  if (!workflowId || !setup) return null
  const unmet = items.filter(item => !item.connected).length
  const total = items.length
  if (total === 0) return null

  return (
    <div className="pointer-events-auto absolute bottom-4 left-4 z-40 w-80 rounded-lg border border-amber-300 bg-white shadow-lg">
      <button type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left" onClick={() => setCollapsed(value => !value)}>
        {loading ? <Loader2 className="h-4 w-4 animate-spin text-amber-500" /> : <ListChecks className="h-4 w-4 text-amber-500" />}
        <span className="flex-1 text-xs font-semibold text-slate-800">
          {unmet === 0 ? 'Setup complete' : `Setup Required (${total - unmet} of ${total} Connected)`}
        </span>
        <span className="text-[10px] text-slate-400">{setup.slug ? `from /${setup.slug}` : 'marketplace'}</span>
      </button>
      {!collapsed && (
        <div className="max-h-56 space-y-1 overflow-y-auto border-t border-amber-100 px-3 py-2">
          {items.map(item => (
            <div key={`${item.kind}:${item.ref}`} className="flex items-start gap-2 text-[11px] leading-snug">
              {item.connected
                ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-500" />
                : <CircleDashed className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />}
              <span className={item.connected ? 'text-slate-400 line-through' : 'text-slate-700'}>{item.label}</span>
            </div>
          ))}
          {unmet > 0 && (
            <p className="pt-1 text-[10px] text-slate-500">
              Publishing is disabled until every credential node is connected — the server refuses the publish with the first missing one.
            </p>
          )}
        </div>
      )}
    </div>
  )
}
