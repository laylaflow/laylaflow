'use client'

import { useEffect, useMemo, useState } from 'react'
import { Check, Copy, KeyRound, Sparkles } from 'lucide-react'
import { toast } from 'sonner'
import { api, ApiClientError } from '@/lib/api-client'
import { MCP_ENDPOINT_PATH, MCP_MAX_ALLOWED_WORKFLOWS } from '@/lib/api-token-scopes'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'

/**
 * 1-click connect hub. Creates a token scoped to the workflows the user picks,
 * then shows setup for Claude, ChatGPT and Gemini. The plaintext token exists
 * only in this component's state: it is shown once after creation and is never
 * fetched again. Closing or regenerating the hub drops it.
 */

// Real token scopes. The spec's executions:run and approvals:decide do not exist.
export const CONNECT_HUB_SCOPES = [
  'workflows:read', 'workflows:write', 'executions:read', 'executions:write',
  'approvals:read', 'approvals:write', 'mcp:access', 'mcp:execute',
] as const

export const STARTER_PROMPTS = [
  'Run my lead research workflow on the topic I give you, and ask me to approve each outreach message before anything is sent.',
  'List my workflows, then run the latest test for the one I choose and summarise the result.',
  'Create a Data Store called Invoices with a table for invoice number, client, amount and date, and a webhook that logs each new invoice.',
] as const

type Workflow = { id: string; name: string }
type Tab = 'claude' | 'chatgpt' | 'gemini'

export function buildClaudeDesktopConfig(appUrl: string, token: string): string {
  return JSON.stringify({
    mcpServers: {
      laylaflow: {
        url: `${appUrl}${MCP_ENDPOINT_PATH}`,
        headers: { Authorization: `Bearer ${token}` },
      },
    },
  }, null, 2)
}

export function buildClaudeCommand(appUrl: string, token: string): string {
  return `claude mcp add --transport http laylaflow ${appUrl}${MCP_ENDPOINT_PATH} --header "Authorization: Bearer ${token}"`
}

export function buildGeminiCommand(appUrl: string, token: string): string {
  return `gemini mcp add --transport http laylaflow ${appUrl}${MCP_ENDPOINT_PATH} -H "Authorization: Bearer ${token}"`
}

export function buildGeminiSettings(appUrl: string, token: string): string {
  return JSON.stringify({
    mcpServers: {
      laylaflow: {
        httpUrl: `${appUrl}${MCP_ENDPOINT_PATH}`,
        headers: { Authorization: `Bearer ${token}` },
      },
    },
  }, null, 2)
}

function CopyBlock({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      toast.error('Copy failed. Select the text and copy it manually.')
    }
  }
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <Label className="text-xs">{label}</Label>
        <Button variant="outline" size="sm" onClick={() => void copy()}>
          {copied ? <Check className="mr-1.5 size-3.5" /> : <Copy className="mr-1.5 size-3.5" />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-md border bg-slate-50 p-3 font-mono text-xs">{value}</pre>
    </div>
  )
}

export default function AiAssistantConnectHub({ workflowOptions }: { workflowOptions?: Workflow[] }) {
  const [tab, setTab] = useState<Tab>('claude')
  const [name, setName] = useState('AI assistant')
  const [workflows, setWorkflows] = useState<Workflow[]>(workflowOptions ?? [])
  const [selected, setSelected] = useState<string[]>([])
  const [submitting, setSubmitting] = useState(false)
  const [token, setToken] = useState<string | null>(null)
  const [appUrl, setAppUrl] = useState('')

  useEffect(() => { setAppUrl(window.location.origin) }, [])

  useEffect(() => {
    if (workflowOptions) { setWorkflows(workflowOptions); return }
    let cancelled = false
    api.get<{ data: Array<{ id: string; name: string }> }>('/api/v1/workflows?pageSize=100')
      .then(response => {
        if (!cancelled && response.success && response.data) {
          setWorkflows((response.data.data || []).map(item => ({ id: String(item.id), name: String(item.name) })))
        }
      })
      .catch(() => { if (!cancelled) toast.error('Could not load your workflows') })
    return () => { cancelled = true }
  }, [workflowOptions])

  const toggle = (id: string) => setSelected(current =>
    current.includes(id) ? current.filter(value => value !== id)
      : current.length >= MCP_MAX_ALLOWED_WORKFLOWS ? current : [...current, id])

  // Drop the plaintext token when the hub unmounts.
  useEffect(() => () => setToken(null), [])

  const generate = async () => {
    if (name.trim().length < 2) { toast.error('Give the connection a name of at least 2 characters'); return }
    if (selected.length === 0) { toast.error('Choose at least one workflow for the assistant to use'); return }
    setSubmitting(true)
    try {
      const response = await api.post<{ token: string }>('/api/v1/api-tokens', {
        name: name.trim(),
        scopes: [...CONNECT_HUB_SCOPES],
        mcpWorkflowIds: selected,
        mcpRunsNeedApproval: true,
        expiryDays: 90,
      })
      if (!response.success || !response.data?.token) throw new Error(response.success ? 'Missing token in response' : response.error)
      setToken(response.data.token)
      toast.success('Connection created. Copy the setup now, the token is shown once.')
    } catch (error) {
      toast.error(error instanceof ApiClientError ? error.message : error instanceof Error ? error.message : 'Could not create the connection')
    } finally {
      setSubmitting(false)
    }
  }

  const shownToken = token ?? '<your-token-here>'
  const openApiUrl = `${appUrl}/api/openapi.json`
  const mcpUrl = `${appUrl}${MCP_ENDPOINT_PATH}`
  const configs = useMemo(() => ({
    claudeJson: buildClaudeDesktopConfig(appUrl, shownToken),
    claudeCli: buildClaudeCommand(appUrl, shownToken),
    geminiCli: buildGeminiCommand(appUrl, shownToken),
    geminiSettings: buildGeminiSettings(appUrl, shownToken),
  }), [appUrl, shownToken])

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><Sparkles className="size-4" />1-click AI assistant connect</CardTitle>
        <CardDescription>
          Pick the workflows an assistant may use, generate a token, and paste the setup into Claude, ChatGPT or Gemini.
          Runs need your approval by default.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="space-y-3 rounded-md border p-3">
          <div className="space-y-1.5">
            <Label htmlFor="connect-name">Connection name</Label>
            <Input id="connect-name" value={name} onChange={event => setName(event.target.value)} maxLength={80} />
          </div>
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>Workflows this assistant may use</Label>
              <Badge variant="secondary">{selected.length} selected</Badge>
            </div>
            {workflows.length === 0 ? (
              <p className="text-xs text-slate-500">No workflows yet. Create one first.</p>
            ) : (
              <div className="max-h-40 space-y-1 overflow-y-auto">
                {workflows.map(workflow => (
                  <label key={workflow.id} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={selected.includes(workflow.id)} onChange={() => toggle(workflow.id)} />
                    <span className="truncate">{workflow.name}</span>
                  </label>
                ))}
              </div>
            )}
          </div>
          <Button className="w-full" onClick={() => void generate()} disabled={submitting || selected.length === 0}>
            <KeyRound className="mr-2 size-4" />{submitting ? 'Generating...' : 'Generate 1-Click Config'}
          </Button>
        </div>

        {token && (
          <Alert>
            <KeyRound className="size-4" />
            <AlertTitle>Token shown once</AlertTitle>
            <AlertDescription>
              The setup below includes your token. Copy it now. It is not stored in plaintext and cannot be shown again.
              Revoke it from the list below if it leaks.
            </AlertDescription>
          </Alert>
        )}

        <div className="space-y-2">
          <Label className="text-xs">Starter prompts</Label>
          <div className="flex flex-wrap gap-2">
            {STARTER_PROMPTS.map(prompt => (
              <button
                key={prompt}
                type="button"
                className="rounded-full border px-3 py-1 text-left text-xs text-slate-600 hover:bg-slate-50"
                onClick={() => { void navigator.clipboard.writeText(prompt).then(() => toast.success('Prompt copied')).catch(() => toast.error('Copy failed')) }}
              >
                {prompt.length > 70 ? `${prompt.slice(0, 67)}...` : prompt}
              </button>
            ))}
          </div>
        </div>

        <Tabs value={tab} onValueChange={value => setTab(value as Tab)}>
          <TabsList>
            <TabsTrigger value="claude">Claude</TabsTrigger>
            <TabsTrigger value="chatgpt">ChatGPT</TabsTrigger>
            <TabsTrigger value="gemini">Gemini</TabsTrigger>
          </TabsList>

          <TabsContent value="claude" className="space-y-4">
            <p className="text-xs text-slate-500">Add the server to Claude Desktop, or run the command in Claude Code.</p>
            <CopyBlock label="claude_desktop_config.json" value={configs.claudeJson} />
            <CopyBlock label="Claude Code command" value={configs.claudeCli} />
          </TabsContent>

          <TabsContent value="chatgpt" className="space-y-4">
            <ol className="list-decimal space-y-1.5 pl-5 text-sm text-slate-600">
              <li>In ChatGPT, create a GPT, open Actions, and choose Import from URL.</li>
              <li>Paste the schema URL below. Set Authentication to API Key, type Bearer, and paste the token.</li>
              <li>Save, then try a starter prompt.</li>
            </ol>
            <CopyBlock label="OpenAPI schema URL" value={openApiUrl} />
            <CopyBlock label="Bearer token" value={token ?? '<your-token-here>'} />
          </TabsContent>

          <TabsContent value="gemini" className="space-y-4">
            <p className="text-xs text-slate-500">Run the command, or add the settings snippet to your Gemini CLI settings file.</p>
            <CopyBlock label="Gemini CLI command" value={configs.geminiCli} />
            <CopyBlock label="settings.json" value={configs.geminiSettings} />
          </TabsContent>
        </Tabs>

        <p className="break-all text-xs text-slate-500">MCP endpoint: <span className="font-mono">{mcpUrl}</span></p>
      </CardContent>
    </Card>
  )
}
