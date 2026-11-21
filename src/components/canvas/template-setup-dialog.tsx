'use client'

/**
 * Finish setup: one place to pick the connections and paste the sheet link a template needs, instead of
 * opening every step. Works on whatever is on the canvas, so it fits any workflow, and only fills what is
 * still empty.
 */

import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import { useAppStore } from '@/lib/store'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { describeSetupItem, templateSetup } from '@/lib/template-insert'
import { readToolIntegration } from '@/lib/sub-nodes'
import { matchingIntegrationCredentials, remainingSetup, setupPatches, setupProblems, type SetupValues } from '@/lib/template-setup-apply'

const APP_NAMES: Record<string, string> = { airtable: 'Airtable', stripe: 'Stripe', google_sheets: 'Google Sheets', gmail: 'Gmail', notion: 'Notion', github: 'GitHub' }
const PROVIDER_NAMES: Record<string, string> = { openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Gemini' }

function CredentialPick({ label, value, options, onChange, testId, emptyHint }: {
  label: string
  value: string
  options: { id: string; name: string; note?: string }[]
  onChange: (id: string) => void
  testId: string
  emptyHint: string
}) {
  return (
    <div className="space-y-1">
      <Label className="text-xs text-slate-600">{label}</Label>
      <Select value={value || 'none'} onValueChange={v => onChange(v === 'none' ? '' : v)}>
        <SelectTrigger size="sm" className="w-full text-xs" data-testid={testId}><SelectValue placeholder="Select a connection" /></SelectTrigger>
        <SelectContent>
          <SelectItem value="none">Not now</SelectItem>
          {options.map(o => <SelectItem key={o.id} value={o.id}>{o.name}{o.note ? ` · ${o.note}` : ''}</SelectItem>)}
        </SelectContent>
      </Select>
      {options.length === 0 && <p className="text-[10px] text-slate-400">{emptyHint}</p>}
    </div>
  )
}

export function TemplateSetupDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const definition = useAppStore(s => s.workflowDefinition)
  const credentials = useAppStore(s => s.credentials)
  const projectId = useAppStore(s => s.selectedProjectId)
  const updateNodeData = useAppStore(s => s.updateNodeData)
  const [values, setValues] = useState<SetupValues>({})
  const [problems, setProblems] = useState<string[]>([])

  const items = useMemo(() => templateSetup(definition), [definition])
  const kinds = new Set(items.map(i => i.kind))
  const mine = credentials.filter(c => c.projectId === projectId)
  const options = (integration: string, authType: string) => mine
    .filter(c => c.integrationId.toLowerCase().includes(integration) && String(c.authType).toLowerCase() === authType)
    .map(c => ({ id: c.id, name: c.name, note: c.isValid ? undefined : 'needs attention' }))
  // A step with a plugged-in Chat Model uses that model's key, so only the models that still need a key are asked about.
  const needsKey = new Set(items.find(i => i.kind === 'ai_key')?.nodeIds ?? [])
  const providers = [...new Set(definition.nodes.filter(n => needsKey.has(n.id)).map(n => String(n.data.provider || 'openai')))]
  const toolApps = [...new Set(definition.nodes.filter(n => n.type === 'tool' && items.some(i => i.kind === 'tool' && i.nodeIds.includes(n.id))).map(n => readToolIntegration(n.data)).filter(Boolean))]
  const integrationApps = [...new Set(definition.nodes.filter(n => n.type === 'integration_action' && items.some(i => i.kind === 'integration' && i.nodeIds.includes(n.id))).map(n => String(n.data.integration || '').trim()).filter(Boolean))]
  const toolsWithoutApp = definition.nodes.some(n => n.type === 'tool' && items.some(i => i.kind === 'tool' && i.nodeIds.includes(n.id)) && !readToolIntegration(n.data))
  const anyOptions = (integration: string) => matchingIntegrationCredentials(mine, integration).map(c => ({ id: c.id, name: c.name, note: c.isValid ? undefined : 'needs attention' }))
  const sheetSteps = definition.nodes.filter(n => n.type === 'spreadsheet')
  const httpSteps = definition.nodes.filter(n => n.type === 'http_request' && items.some(i => i.kind === 'url' && i.nodeIds.includes(n.id)))
  const set = (patch: Partial<SetupValues>) => { setProblems([]); setValues(v => ({ ...v, ...patch })) }
  const rangeOf = (id: string, current: unknown) => values.ranges?.[id] ?? String(current ?? '')

  const save = () => {
    const found = setupProblems(values)
    setProblems(found)
    if (found.length) return
    const patches = setupPatches(definition, values)
    for (const { nodeId, patch } of patches) updateNodeData(nodeId, patch)
    const left = remainingSetup(definition, patches)
    toast.success(patches.length ? `Saved setup on ${patches.length} step${patches.length === 1 ? '' : 's'}` : 'Nothing to change', {
      description: left.length ? `Still needed: ${left.map(describeSetupItem).join(', ')}.` : 'Everything this workflow needs is connected.',
    })
    setValues({})
    onClose()
  }

  return (
    <Dialog open={open} onOpenChange={o => { if (!o) onClose() }}>
      <DialogContent className="max-h-[85vh] max-w-lg overflow-y-auto" data-testid="template-setup-dialog">
        <DialogHeader>
          <DialogTitle>Finish setup</DialogTitle>
          <DialogDescription>Pick each connection once. It is applied to every step that needs it. Steps you already set up are left alone.</DialogDescription>
        </DialogHeader>

        {items.length === 0 ? (
          <p className="py-4 text-sm text-slate-500" data-testid="setup-done">Everything this workflow needs is connected.</p>
        ) : (
          <div className="space-y-4">
            {kinds.has('ai_key') && providers.map(p => (
              <CredentialPick key={p} label={`${PROVIDER_NAMES[p] || p} API key`} testId={`setup-ai-${p}`}
                value={values.aiCredentials?.[p] || ''} options={options(p, 'api_key')}
                onChange={id => set({ aiCredentials: { ...values.aiCredentials, [p]: id } })}
                emptyHint="No matching key in this project. Add one under Credentials, or leave it to use the server key if one is configured." />
            ))}
            {toolApps.map(app => (
              <CredentialPick key={app} label={`${APP_NAMES[app] || app} connection for the AI's tool`} testId={`setup-tool-${app}`}
                value={values.toolCredentials?.[app] || ''} options={anyOptions(app)}
                onChange={id => set({ toolCredentials: { ...values.toolCredentials, [app]: id } })}
                emptyHint={`No ${APP_NAMES[app] || app} connection in this project. Add one under Credentials first.`} />
            ))}
            {toolsWithoutApp && <p className="text-[11px] text-slate-400">A Tool with no app chosen is set up in the Tool itself.</p>}
            {kinds.has('integration') && integrationApps.map(app => (
              <CredentialPick key={app} label={`${APP_NAMES[app] || app.replace(/_/g, ' ')} connection`} testId={`setup-integration-${app}`}
                value={values.integrationCredentialIds?.[app] || ''} options={anyOptions(app)}
                onChange={id => set({ integrationCredentialIds: { ...values.integrationCredentialIds, [app]: id } })}
                emptyHint={`No ${APP_NAMES[app] || app.replace(/_/g, ' ')} connection in this project. Add one under Credentials first.`} />
            ))}
            {kinds.has('whatsapp') && <CredentialPick label="Twilio (WhatsApp) connection" testId="setup-whatsapp" value={values.whatsappCredentialId || ''}
              options={[...options('twilio', 'basic_auth'), ...options('twilio', 'api_key')]}
              onChange={id => set({ whatsappCredentialId: id })}
              emptyHint="No Twilio connection in this project. Add an Account SID and Auth Token under Credentials first." />}
            {kinds.has('slack') && <CredentialPick label="Slack connection" testId="setup-slack" value={values.slackCredentialId || ''} options={options('slack', 'oauth2')} onChange={id => set({ slackCredentialId: id })} emptyHint="No Slack connection in this project. Add one under Credentials first." />}
            {kinds.has('zendesk') && (
              <>
                <CredentialPick label="Zendesk connection" testId="setup-zendesk" value={values.zendeskCredentialId || ''} options={[...options('zendesk', 'basic_auth'), ...options('zendesk', 'api_key')]} onChange={id => set({ zendeskCredentialId: id })} emptyHint="No Zendesk connection in this project. Add one under Credentials first (agent email and API token)." />
                <div className="space-y-1"><Label className="text-xs text-slate-600">Zendesk subdomain</Label><Input className="h-8 text-xs" placeholder="acme (for acme.zendesk.com)" value={values.zendeskSubdomain || ''} onChange={e => set({ zendeskSubdomain: e.target.value })} data-testid="setup-zendesk-subdomain" /></div>
              </>
            )}
            {kinds.has('calendar') && <CredentialPick label="Google Calendar connection" testId="setup-calendar" value={values.calendarCredentialId || ''} options={options('google_calendar', 'oauth2')} onChange={id => set({ calendarCredentialId: id })} emptyHint="No Google Calendar connection in this project. Add one under Credentials first." />}
            {kinds.has('github') && <CredentialPick label="GitHub connection" testId="setup-github" value={values.githubCredentialId || ''} options={[...options('github', 'oauth2'), ...options('github', 'bearer_token')]} onChange={id => set({ githubCredentialId: id })} emptyHint="No GitHub connection in this project. Add one under Credentials first." />}
            {kinds.has('gmail') && <CredentialPick label="Gmail connection" testId="setup-gmail" value={values.gmailCredentialId || ''} options={options('gmail', 'oauth2')} onChange={id => set({ gmailCredentialId: id })} emptyHint="No Gmail connection in this project. Add one under Credentials first." />}
            {kinds.has('recipient') && (
              <div className="space-y-1">
                <Label className="text-xs text-slate-600">Email recipient</Label>
                <Input className="h-8 text-xs" placeholder="manager@company.com" value={values.recipient || ''} onChange={e => set({ recipient: e.target.value })} data-testid="setup-recipient" />
              </div>
            )}
            {(kinds.has('sheets') || kinds.has('spreadsheet')) && (
              <div className="space-y-3 rounded-lg border border-slate-200 p-3">
                {kinds.has('sheets') && <CredentialPick label="Google Sheets connection" testId="setup-sheets" value={values.sheetsCredentialId || ''} options={options('google_sheets', 'oauth2')} onChange={id => set({ sheetsCredentialId: id })} emptyHint="No Google Sheets connection in this project. Add one under Credentials first." />}
                {sheetSteps.some(n => !String(n.data.spreadsheet || '').trim()) && (
                  <div className="space-y-1">
                    <Label className="text-xs text-slate-600">Spreadsheet link</Label>
                    <Input className="h-8 text-xs" placeholder="https://docs.google.com/spreadsheets/d/..." value={values.spreadsheet || ''} onChange={e => set({ spreadsheet: e.target.value })} data-testid="setup-spreadsheet" />
                    <p className="text-[10px] text-slate-400">Used for every Spreadsheet step. The sheet must be shared with the connected Google account.</p>
                  </div>
                )}
                <div className="space-y-1.5">
                  <Label className="text-xs text-slate-600">Tab and range for each step</Label>
                  {sheetSteps.map(n => (
                    <div key={n.id} className="flex items-center gap-2">
                      <span className="w-40 shrink-0 truncate text-[11px] text-slate-500" title={String(n.data.label || n.id)}>{String(n.data.operation) === 'append_row' ? 'Add: ' : 'Read: '}{String(n.data.label || n.id)}</span>
                      <Input className="h-7 text-xs" value={rangeOf(n.id, n.data.range)} onChange={e => set({ ranges: { ...values.ranges, [n.id]: e.target.value } })} data-testid={`setup-range-${n.id}`} />
                    </div>
                  ))}
                  <p className="text-[10px] text-slate-400">Rename a tab here to match your own sheet, for example Leads!A:H.</p>
                </div>
              </div>
            )}
            {httpSteps.length > 0 && (
              <div className="space-y-1.5">
                <Label className="text-xs text-slate-600">Request addresses</Label>
                {httpSteps.map(n => (
                  <div key={n.id} className="flex items-center gap-2">
                    <span className="w-40 shrink-0 truncate text-[11px] text-slate-500">{String(n.data.label || n.id)}</span>
                    <Input className="h-7 text-xs" placeholder="https://..." value={values.urls?.[n.id] || ''} onChange={e => set({ urls: { ...values.urls, [n.id]: e.target.value } })} data-testid={`setup-url-${n.id}`} />
                  </div>
                ))}
              </div>
            )}
            {(kinds.has('connector') || kinds.has('sub_workflow')) && <p className="text-[11px] text-slate-400">Custom connectors and sub-workflows are chosen in the step itself.</p>}
            {problems.length > 0 && <ul className="space-y-0.5 text-[11px] text-red-600" data-testid="setup-problems">{problems.map(p => <li key={p}>{p}</li>)}</ul>}
          </div>
        )}

        <DialogFooter>
          <Button variant="ghost" size="sm" onClick={onClose} data-testid="setup-skip">{items.length ? 'Skip for now' : 'Close'}</Button>
          {items.length > 0 && <Button size="sm" onClick={save} data-testid="setup-save">Save setup</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
