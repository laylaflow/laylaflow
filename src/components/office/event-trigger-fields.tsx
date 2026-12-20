'use client'

import { useEffect, useState } from 'react'
import { api } from '@/lib/api-client'
import { Label } from '@/components/ui/label'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { EVENT_TRIGGER_INTEGRATION_OPTIONS } from '@/lib/event-trigger-options'
import type { TriggerEventConfig } from '@/lib/office-types'
import { eventTriggerGap } from '@/lib/office-event-gap'
import { EVENT_TRIGGER_SETTING_FIELDS, eventTriggerSettingLabel } from '@/lib/event-trigger-settings'

type SavedConnection = { id: string; name: string; integration_id: string; is_valid?: boolean }

export const EMPTY_EVENT: TriggerEventConfig = { integration: 'rss', credentialId: '', config: { feedUrl: '' }, pollIntervalSeconds: 300 }

const FIELD_LABELS: Record<string, string> = {
  feedUrl: 'Feed URL', query: 'Search', label: 'Label', repo: 'Repository (owner/name)', labels: 'Labels', chatIds: 'Chat IDs',
  channelId: 'Channel ID', spreadsheetId: 'Spreadsheet ID', range: 'Range', headerRow: 'First row is a header', calendarId: 'Calendar ID',
  includeBots: 'Include bots', includeCancelled: 'Include cancelled events', formId: 'Form ID', projectId: 'Project ID', databaseId: 'Database ID',
}

/** Pick the app whose new events start this trigger, the saved connection to poll with, and its settings. */
export function EventTriggerFields({ value, onChange }: { value: TriggerEventConfig; onChange: (next: TriggerEventConfig) => void }) {
  const [connections, setConnections] = useState<SavedConnection[]>([])
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    let live = true
    api.get<unknown>('/api/v1/credentials?limit=100').then(creds => {
      if (!live) return
      if (creds.success) {
        const raw = creds.data as { data?: SavedConnection[] } | SavedConnection[] | undefined
        setConnections(Array.isArray(raw) ? raw : Array.isArray(raw?.data) ? raw.data : [])
      }
      setLoaded(true)
    }).catch(() => { if (live) setLoaded(true) })
    return () => { live = false }
  }, [])

  const option = EVENT_TRIGGER_INTEGRATION_OPTIONS.find(item => item.id === value.integration)
  const needsConnection = value.integration !== 'rss'
  const matching = connections.filter(connection => connection.integration_id === value.integration)
  const usable = matching.filter(connection => connection.is_valid !== false)
  const defaults = (option?.defaultConfig ?? {}) as Record<string, unknown>
  const gap = eventTriggerGap(value)
  // Settings the server needs that the app's default config does not list still get a box.
  const settingFields = EVENT_TRIGGER_SETTING_FIELDS[value.integration] ?? []
  const extraSettings = settingFields.filter(field => !(field.key in defaults))

  return (
    <div className="grid gap-2 rounded-md border border-slate-200 p-2.5" data-testid="office-event-trigger-fields">
      <p className="text-xs font-semibold text-slate-700">Start when something new happens in an app</p>
      <div className="grid gap-1">
        <Label className="text-xs">App and event</Label>
        <Select
          value={value.integration}
          onValueChange={id => {
            const next = EVENT_TRIGGER_INTEGRATION_OPTIONS.find(item => item.id === id)
            onChange({ ...value, integration: id, credentialId: '', config: { ...((next?.defaultConfig ?? {}) as Record<string, unknown>) } })
          }}
        >
          <SelectTrigger aria-label="App and event"><SelectValue placeholder="Choose an app" /></SelectTrigger>
          <SelectContent>{EVENT_TRIGGER_INTEGRATION_OPTIONS.map(item => <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>)}</SelectContent>
        </Select>
      </div>
      {needsConnection && (
        <div className="grid gap-1">
          <Label className="text-xs">Saved connection</Label>
          <Select value={value.credentialId || undefined} onValueChange={id => onChange({ ...value, credentialId: id })}>
            <SelectTrigger aria-label="Saved connection"><SelectValue placeholder={usable.length ? 'Choose a connection' : 'No connection saved for this app yet'} /></SelectTrigger>
            <SelectContent>{matching.map(connection => <SelectItem key={connection.id} value={connection.id}>{connection.name}{connection.is_valid === false ? ' (needs reconnecting)' : ''}</SelectItem>)}</SelectContent>
          </Select>
          {usable.length === 0 && loaded && <p className="text-[11px] text-amber-600">Connect this app under Integrations first. Until then the trigger checks nothing.</p>}
        </div>
      )}
      {Object.entries(defaults).map(([key, fallback]) => typeof fallback === 'boolean' ? (
        <div key={key} className="flex items-center justify-between gap-2">
          <Label className="text-xs">{FIELD_LABELS[key] || key}</Label>
          <Switch checked={value.config[key] === undefined ? fallback : value.config[key] === true} onCheckedChange={checked => onChange({ ...value, config: { ...value.config, [key]: checked } })} aria-label={FIELD_LABELS[key] || key} />
        </div>
      ) : (
        <div key={key} className="grid gap-1">
          <Label className="text-xs">{FIELD_LABELS[key] || eventTriggerSettingLabel(key) || key}</Label>
          <Input value={String(value.config[key] ?? '')} onChange={event => onChange({ ...value, config: { ...value.config, [key]: event.target.value } })} className="h-8 text-xs" placeholder={key === 'feedUrl' ? 'https://example.com/feed.xml' : settingFields.find(field => field.key === key)?.placeholder} />
          {settingFields.find(field => field.key === key)?.help && <p className="text-[11px] text-slate-400">{settingFields.find(field => field.key === key)?.help}</p>}
        </div>
      ))}
      {extraSettings.map(field => (
        <div key={field.key} className="grid gap-1">
          <Label className="text-xs">{field.label}</Label>
          <Input value={String(value.config[field.key] ?? '')} onChange={event => onChange({ ...value, config: { ...value.config, [field.key]: event.target.value } })} className="h-8 text-xs" placeholder={field.placeholder} />
          {field.help && <p className="text-[11px] text-slate-400">{field.help}</p>}
        </div>
      ))}
      <div className="grid gap-1">
        <Label className="text-xs">Check every (minutes)</Label>
        <Input type="number" min={1} max={1440} value={Math.round(value.pollIntervalSeconds / 60)} onChange={event => { const minutes = Math.round(Number(event.target.value)); onChange({ ...value, pollIntervalSeconds: Number.isFinite(minutes) ? Math.min(1440, Math.max(1, minutes)) * 60 : 300 }) }} className="h-8 text-xs" />
      </div>
      <p className="text-[11px] text-slate-400">The first check only remembers what is already there, so old items never start runs. After that each new item starts one run with its details as {'{{trigger.field}}'}.</p>
      {gap && <p className="text-[11px] text-amber-600">{gap} The trigger checks nothing until this is done.</p>}
    </div>
  )
}
