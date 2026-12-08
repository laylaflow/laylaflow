'use client'

import { useCallback, useEffect, useState } from 'react'
import { ShieldHalf, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { useAppStore } from '@/lib/store'
import { api, ApiClientError } from '@/lib/api-client'
import { SCOPABLE_INTEGRATIONS } from '@/services/agent-resource-scope'
import { DEFAULT_TOOL_POLICY, KNOWN_AGENT_INTEGRATIONS, describePolicy, formFromPolicy, isDefaultPolicy, payloadFromForm, type ToolPolicyForm, type ToolPolicyShape } from '@/lib/agent-tool-policy-form'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

const errorText = (error: unknown, fallback: string) => (error instanceof ApiClientError ? error.message : error instanceof Error ? error.message : fallback)

const RESOURCE_HINT: Record<string, string> = {
  github: 'owner/repo, for example acme/website',
  google_sheets: 'spreadsheet ids',
  notion: 'database ids (and parent page ids for new pages)',
  airtable: 'a base id, or base_id/table',
  mcp: 'MCP server ids; every tool on a listed server is allowed, all other servers are refused',
}

export default function AgentToolPolicyPage() {
  const user = useAppStore(s => s.user)
  const isAdmin = user?.role === 'owner' || user?.role === 'admin'
  const [policy, setPolicy] = useState<ToolPolicyShape>(DEFAULT_TOOL_POLICY)
  const [form, setForm] = useState<ToolPolicyForm>(formFromPolicy(DEFAULT_TOOL_POLICY))
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const response = await api.get<{ policy: ToolPolicyShape }>('/api/v1/ai/agent-tool-policy')
      if (!response.success || !response.data) throw new Error(response.success ? 'No policy returned' : response.error)
      setPolicy(response.data.policy); setForm(formFromPolicy(response.data.policy))
    } catch (error) { toast.error(errorText(error, 'Could not load the agent tool policy')) }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { void load() }, [load])

  const put = async (payload: ToolPolicyShape, done: string) => {
    setBusy(true)
    try {
      const response = await api.put('/api/v1/ai/agent-tool-policy', payload)
      if (!response.success) throw new Error(response.error)
      toast.success(done); await load()
    } catch (error) { toast.error(errorText(error, 'Could not save the policy')) }
    finally { setBusy(false) }
  }
  const save = async () => {
    const result = payloadFromForm(form)
    if ('error' in result) { toast.error(result.error); return }
    await put(result.payload, 'Agent tool policy saved')
  }
  const reset = async () => {
    if (!window.confirm('Remove all agent tool restrictions? Any integration, MCP tools and action proposals become available again, and the call and iteration limits are cleared.')) return
    await put(DEFAULT_TOOL_POLICY, 'Agent tool policy reset')
  }

  const locked = !isAdmin || busy || loading
  const toggleIntegration = (id: string, on: boolean) =>
    setForm(current => ({ ...current, integrations: on ? [...new Set([...current.integrations, id])] : current.integrations.filter(item => item !== id) }))

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-6">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2"><ShieldHalf className="h-5 w-5" /><h1 className="text-xl font-semibold">Agent Tool Policy</h1></div>
        <Button variant="outline" size="sm" disabled={loading} onClick={() => void load()}><RefreshCw className={`mr-1 h-3 w-3 ${loading ? 'animate-spin' : ''}`} />Refresh</Button>
      </div>
      <p className="text-sm text-muted-foreground">Current: {describePolicy(policy)}</p>
      <Alert>
        <AlertTitle>What this controls</AlertTitle>
        <AlertDescription>Limits what an AI agent run may use. It is checked on the server when a run starts, so it applies to every client. A run that asks for something the policy does not allow is refused with a clear error, not silently reduced. If the policy cannot be read, runs that use tools are refused. Changes apply to runs that start after you save; a run already in progress is not affected. It limits tools (project integrations, MCP and action proposals); it does not limit plain model calls. It can limit an integration to specific repositories, spreadsheets, databases or bases (below), but not to a single project.</AlertDescription>
      </Alert>
      {!isAdmin && <p className="text-xs text-muted-foreground">Only owners and admins can change the policy.</p>}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Allowed integrations</CardTitle>
          <CardDescription>Which project integrations agent tools may use. Off means any integration.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center justify-between gap-4">
            <Label htmlFor="tp-restrict">Only allow the integrations I pick</Label>
            <Switch id="tp-restrict" checked={form.restrict} disabled={locked} onCheckedChange={checked => setForm(current => ({ ...current, restrict: checked }))} />
          </div>
          {form.restrict && (
            <>
              <div className="grid gap-1 sm:grid-cols-2">
                {KNOWN_AGENT_INTEGRATIONS.map(id => (
                  <label key={id} className="flex items-center gap-2 rounded-md border px-3 py-2 text-sm">
                    <input type="checkbox" checked={form.integrations.includes(id)} disabled={locked} onChange={event => toggleIntegration(id, event.target.checked)} />
                    <span className="font-mono text-xs">{id}</span>
                  </label>
                ))}
              </div>
              <div>
                <Label htmlFor="tp-extra">Other integration ids (one per line)</Label>
                <Textarea id="tp-extra" value={form.extra} disabled={locked} placeholder="my_integration" onChange={event => setForm(current => ({ ...current, extra: event.target.value }))} />
              </div>
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Limit to specific resources</CardTitle>
          <CardDescription>Optional. List the only repositories, spreadsheets, databases, bases or MCP servers an agent may touch. Leave a box empty for no limit on that integration. Applies to reads, proposals and the moment an approved action is executed. Stripe and Gmail cannot be limited this way.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3" data-testid="resource-limits">
          {SCOPABLE_INTEGRATIONS.map(id => (
            <div key={id}>
              <Label htmlFor={`tp-res-${id}`}><span className="font-mono text-xs">{id}</span> — {RESOURCE_HINT[id] ?? 'one resource per line'}</Label>
              <Textarea id={`tp-res-${id}`} rows={3} value={form.resources[id] ?? ''} disabled={locked} placeholder="No limit" onChange={event => setForm(current => ({ ...current, resources: { ...current.resources, [id]: event.target.value } }))} />
            </div>
          ))}
          {Object.keys(form.preservedResources).length > 0 && <p className="text-xs text-muted-foreground">Limits set elsewhere for {Object.keys(form.preservedResources).join(', ')} are kept as they are.</p>}
          <p className="text-xs text-muted-foreground">An agent that names a resource not on the list is refused, and a call that names no valid resource is refused too. Names are matched ignoring upper/lower case for GitHub, and ignoring hyphens for Notion ids.</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Tool types</CardTitle>
          <CardDescription>Switch off a whole kind of tool.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center justify-between gap-4">
            <Label htmlFor="tp-mcp">Allow MCP tools</Label>
            <Switch id="tp-mcp" checked={form.mcpEnabled} disabled={locked} onCheckedChange={checked => setForm(current => ({ ...current, mcpEnabled: checked }))} />
          </div>
          <div className="flex items-center justify-between gap-4">
            <Label htmlFor="tp-proposals">Allow action proposals (a person still has to approve each one)</Label>
            <Switch id="tp-proposals" checked={form.proposalsEnabled} disabled={locked} onCheckedChange={checked => setForm(current => ({ ...current, proposalsEnabled: checked }))} />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Run limits</CardTitle>
          <CardDescription>Empty means no extra limit.</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label htmlFor="tp-calls">Tool calls per run (1–100)</Label>
            <Input id="tp-calls" inputMode="numeric" placeholder="No limit" value={form.maxToolCalls} disabled={locked} onChange={event => setForm(current => ({ ...current, maxToolCalls: event.target.value }))} />
            <p className="mt-1 text-xs text-muted-foreground">Counts data tool calls by the agent and its sub-agents together.</p>
          </div>
          <div>
            <Label htmlFor="tp-iterations">Iterations per run (1–20)</Label>
            <Input id="tp-iterations" inputMode="numeric" placeholder="No limit" value={form.maxIterations} disabled={locked} onChange={event => setForm(current => ({ ...current, maxIterations: event.target.value }))} />
            <p className="mt-1 text-xs text-muted-foreground">A run that asks for more is refused.</p>
          </div>
        </CardContent>
      </Card>

      {isAdmin && (
        <div className="flex gap-2">
          <Button disabled={locked} onClick={() => void save()}>Save policy</Button>
          <Button variant="outline" disabled={locked || isDefaultPolicy(policy)} onClick={() => void reset()}>Remove all restrictions</Button>
        </div>
      )}
    </div>
  )
}
