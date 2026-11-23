'use client'

/**
 * Office Role Picker — the "+ Hire Agent" button + dropdown.
 *
 * Shows available agent roles (from office_agent_roles) and lets the
 * user pick one to start a new agent run with that role's system
 * prompt + permission matrix. Also shows the available starter
 * office packs for 1-click onboarding.
 */

import { useState, useEffect, useCallback } from 'react'
import { Plus, Bot, Package } from 'lucide-react'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'

interface AgentRole {
  id: string
  name: string
  roleType: string
  avatar: string
  status: string
}

interface OfficePack {
  key: string
  name: string
  description: string
}

export function HireAgentButton() {
  const [roles, setRoles] = useState<AgentRole[]>([])
  const [packs, setPacks] = useState<OfficePack[]>([])
  const [open, setOpen] = useState(false)
  const [installing, setInstalling] = useState(false)

  const refresh = useCallback(async () => {
    const [rolesResult, packsResult] = await Promise.all([
      api.get<AgentRole[]>('/api/v1/office-agent-roles'),
      api.get<{ packs: OfficePack[] }>('/api/v1/virtual-office/packs'),
    ])
    if (rolesResult.success && rolesResult.data) setRoles(rolesResult.data)
    if (packsResult.success && packsResult.data) setPacks(packsResult.data.packs)
  }, [])

  useEffect(() => {
    void refresh().catch(() => {})
  }, [refresh])

  const installPack = async (packKey: string) => {
    setInstalling(true)
    try {
      const result = await api.post<{ installed: string[]; skipped: string[] }>(`/api/v1/virtual-office/packs/${encodeURIComponent(packKey)}/install`, {})
      if (result.success && result.data) {
        toast.success(`Installed ${result.data.installed.length} agent role${result.data.installed.length === 1 ? '' : 's'}`, {
          description: result.data.installed.join(', ') || 'All roles already existed.',
        })
        void refresh()
      } else {
        toast.error(!result.success ? result.error : 'Failed to install office pack')
      }
    } catch {
      toast.error('Installation failed')
    } finally {
      setInstalling(false)
    }
  }

  return (
    <div className="relative">
      <button
        data-testid="hire-agent-button"
        onClick={() => { setOpen(!open); void refresh().catch(() => {}) }}
        className="flex items-center gap-2 rounded-lg bg-violet-600 px-4 py-2 text-xs font-semibold text-white hover:bg-violet-700"
      >
        <Plus className="h-4 w-4" /> Hire Agent
      </button>
      {open && (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div data-testid="hire-agent-menu" className="absolute right-0 z-20 mt-2 w-80 rounded-xl border border-white/10 bg-slate-900 p-3 shadow-2xl">
            {roles.length > 0 && (
              <>
                <p className="mb-2 text-[10px] font-semibold uppercase tracking-wide text-slate-500">Your Agents</p>
                <div className="space-y-1">
                  {roles.map((role) => (
                    <div key={role.id} data-testid="agent-role-option" className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-slate-200 hover:bg-slate-800">
                      <span className="text-base">{role.avatar || '🤖'}</span>
                      <div>
                        <p className="font-medium">{role.name}</p>
                        <p className="text-[9px] capitalize text-slate-500">{role.roleType.replace('_', ' ')}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
            {packs.length > 0 && (
              <>
                <p className="mb-2 mt-3 text-[10px] font-semibold uppercase tracking-wide text-slate-500">Starter Office Packs</p>
                <div className="space-y-1">
                  {packs.map((pack) => (
                    <button
                      key={pack.key}
                      data-testid="office-pack-option"
                      onClick={() => void installPack(pack.key)}
                      disabled={installing}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                    >
                      <Package className="h-3.5 w-3.5 shrink-0 text-violet-400" />
                      <div className="min-w-0">
                        <p className="truncate font-medium">{pack.name}</p>
                        <p className="truncate text-[9px] text-slate-500">{pack.description}</p>
                      </div>
                    </button>
                  ))}
                </div>
              </>
            )}
            {roles.length === 0 && packs.length === 0 && (
              <p className="py-4 text-center text-[10px] text-slate-500">No agent roles yet. Install a starter pack above.</p>
            )}
          </div>
        </>
      )}
    </div>
  )
}
