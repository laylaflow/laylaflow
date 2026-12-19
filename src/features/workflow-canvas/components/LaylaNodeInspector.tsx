import React from 'react';
import { Plus, Settings2, Sparkles, Trash2, X } from 'lucide-react';
import { useWorkflowStore } from '../store/useWorkflowStore';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useAppStore } from '@/lib/store';
import { parseRouterRoutes } from '@/lib/router-branches';

interface RouterBranchBuilderProps {
  nodeId: string;
  data: Record<string, unknown>;
}

export function RouterBranchBuilder({ nodeId, data }: RouterBranchBuilderProps) {
  const addRouterRoute = useAppStore((state) => state.addRouterRoute);
  const removeRouterRoute = useAppStore((state) => state.removeRouterRoute);
  const setRouterDefaultRoute = useAppStore((state) => state.setRouterDefaultRoute);
  const routes = parseRouterRoutes(data.routes);
  const storedFallback = String(data.defaultRoute || routes[0]);
  const fallbackRoute = routes.includes(storedFallback) ? storedFallback : routes[0];
  const caseRoutes = routes.filter((route) => route !== fallbackRoute);

  return (
    <section className="space-y-2 rounded-md border border-slate-200 p-3" data-testid="router-branch-builder">
      <div className="flex items-center justify-between gap-2">
        <div>
          <Label className="text-xs text-slate-700">Branch outputs</Label>
          <p className="mt-0.5 text-[10px] text-slate-500">Add as many routes as this workflow needs.</p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="h-7 gap-1 px-2 text-[10px]"
          onClick={() => addRouterRoute(nodeId)}
          data-testid="router-add-branch"
        >
          <Plus className="h-3 w-3" />
          Add case
        </Button>
      </div>

      <div className="space-y-1.5">
        {caseRoutes.map((route, index) => (
          <div key={route} className="flex items-center gap-2 rounded-md border border-slate-200 px-2 py-1.5">
            <span className="min-w-14 text-[10px] font-semibold text-slate-700">Case {index + 1}</span>
            <code className="min-w-0 flex-1 truncate text-[10px] text-slate-500">{route}</code>
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="h-6 w-6 shrink-0 text-slate-400 hover:text-rose-600"
              aria-label={'Remove branch ' + route}
              title="Remove this branch and its outgoing connections"
              onClick={() => removeRouterRoute(nodeId, route)}
              data-testid={'router-remove-' + route}
            >
              <Trash2 className="h-3 w-3" />
            </Button>
          </div>
        ))}
        <div className="flex items-center gap-2 rounded-md border border-amber-200 bg-amber-50/60 px-2 py-1.5">
          <span className="min-w-14 text-[10px] font-semibold text-amber-800">Fallback</span>
          <Select value={fallbackRoute} onValueChange={(route) => setRouterDefaultRoute(nodeId, route)}>
            <SelectTrigger className="h-7 flex-1 text-[10px]" data-testid="router-fallback-select">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {routes.map((route) => (
                <SelectItem key={route} value={route}>{route}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      <p className="text-[10px] leading-relaxed text-slate-500">
        Each case creates a separate output port. Fallback is the route used when the expression does not match a configured case.
      </p>
    </section>
  );
}

/**
 * Standalone inspector for the separately exported LaylaCanvas experience.
 * The production canvas mounts RouterBranchBuilder inside its existing PropertyPanel.
 */
export function LaylaNodeInspector() {
  const selectedNodeId = useWorkflowStore((state) => state.selectedNodeId);
  const node = useWorkflowStore((state) =>
    state.nodes.find((item) => item.id === selectedNodeId)
  );
  const setSelectedNodeId = useWorkflowStore((state) => state.setSelectedNodeId);
  const updateNodeConfig = useWorkflowStore((state) => state.updateNodeConfig);
  const updateRouterBranch = useWorkflowStore((state) => state.updateRouterBranch);
  const addRouterBranch = useWorkflowStore((state) => state.addRouterBranch);
  const removeRouterBranch = useWorkflowStore((state) => state.removeRouterBranch);
  const addNodeOutputPort = useWorkflowStore((state) => state.addNodeOutputPort);
  const renameNodeOutputPort = useWorkflowStore((state) => state.renameNodeOutputPort);
  const removeNodeOutputPort = useWorkflowStore((state) => state.removeNodeOutputPort);

  if (!node) return null;

  const branches = node.data.outputs.map((port, index) => ({
    ...port,
    displayLabel: port.label ?? (port.id === 'fallback' ? 'Fallback' : 'Case ' + (index + 1)),
  }));
  const defaultJarvisChannels = ['web', 'whatsapp', 'telegram', 'slack'];
  const jarvisChannels = Array.isArray(node.data.config.channels)
    ? node.data.config.channels.filter((channel): channel is string => typeof channel === 'string')
    : defaultJarvisChannels;

  return (
    <aside
      aria-label="Node inspector"
      className="pointer-events-auto fixed right-4 top-20 bottom-6 z-30 flex w-[300px] max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-xl border-[1.5px] border-zinc-900 bg-white font-sans shadow-lg"
    >
      <div className="flex items-center justify-between border-b border-zinc-200 bg-zinc-50 px-3.5 py-3">
        <div className="flex items-center gap-2">
          <Settings2 className="h-4 w-4 text-zinc-700" />
          <div>
            <h2 className="text-xs font-extrabold text-zinc-900">Node Inspector</h2>
            <p className="text-[10px] text-zinc-500">{node.data.variant.replace('_', ' ')}</p>
          </div>
        </div>
        <button type="button" onClick={() => setSelectedNodeId(null)} aria-label="Close node inspector" className="rounded-md p-1 text-zinc-600 hover:bg-zinc-200">
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="flex-1 space-y-4 overflow-y-auto p-3.5">
        <section>
          <p className="text-sm font-bold text-zinc-900">{node.data.title}</p>
          {node.data.subtitle && <p className="text-xs text-zinc-500">{node.data.subtitle}</p>}
        </section>
        <section className="space-y-1.5">
          <label htmlFor="layla-node-icon-url" className="block text-[10px] font-bold uppercase tracking-wide text-zinc-500">Integration icon path</label>
          <input
            id="layla-node-icon-url"
            value={String(node.data.config.iconUrl ?? '')}
            onChange={(event) => updateNodeConfig(node.id, { iconUrl: event.target.value })}
            placeholder="/integrations/stripe.svg"
            className="h-8 w-full rounded-md border border-zinc-300 px-2 text-xs font-mono text-zinc-800 outline-none focus:border-zinc-900"
          />
        </section>
        {node.data.iconKey === 'ai' && node.data.variant === 'trigger' && (
          <section className="space-y-3 rounded-lg border border-emerald-200 bg-emerald-50/40 p-2.5" data-testid="jarvis-trigger-rules">
            <div className="flex items-center gap-1.5 text-[10px] font-mono font-bold uppercase tracking-wider text-zinc-500">
              <Sparkles className="h-3.5 w-3.5 text-emerald-600" />
              <span>LayPilot Trigger Rules</span>
            </div>

            <div>
              <label htmlFor="jarvis-intent-description" className="mb-1 block text-[11px] font-bold text-zinc-800">
                When should LayPilot wake this workflow?
              </label>
              <textarea
                id="jarvis-intent-description"
                rows={3}
                value={String(node.data.config.intentDescription ?? '')}
                placeholder="e.g. When user asks to research a prospect, draft a proposal, or review invoices..."
                onChange={(event) => updateNodeConfig(node.id, { intentDescription: event.target.value })}
                className="w-full resize-none rounded-lg border border-zinc-300 bg-zinc-50 px-2.5 py-1.5 text-xs outline-none focus:border-zinc-900"
              />
            </div>

            <div>
              <label htmlFor="jarvis-trigger-keywords" className="mb-1 block text-[11px] font-bold text-zinc-800">
                Wake Keywords (comma-separated)
              </label>
              <input
                id="jarvis-trigger-keywords"
                type="text"
                value={
                  Array.isArray(node.data.config.triggerKeywords)
                    ? node.data.config.triggerKeywords.join(', ')
                    : String(node.data.config.triggerKeywords ?? '')
                }
                placeholder="research, proposal, invoice, briefing"
                onChange={(event) => updateNodeConfig(node.id, {
                  triggerKeywords: event.target.value.split(',').map((value) => value.trim()).filter(Boolean),
                })}
                className="w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-xs font-mono outline-none focus:border-zinc-900"
              />
            </div>

            <div>
              <label htmlFor="jarvis-whatsapp-phone-number-id" className="mb-1 block text-[11px] font-bold text-zinc-800">
                WhatsApp Business Phone Number ID
              </label>
              <input
                id="jarvis-whatsapp-phone-number-id"
                type="text"
                inputMode="numeric"
                value={String(node.data.config.phoneNumberId ?? '')}
                placeholder="Meta phone_number_id"
                onChange={(event) => updateNodeConfig(node.id, { phoneNumberId: event.target.value.replace(/\D/g, '').slice(0, 30) })}
                className="w-full rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-xs font-mono outline-none focus:border-zinc-900"
              />
              <p className="mt-1 text-[10px] text-zinc-500">Must match the signed Meta webhook's recipient number ID.</p>
            </div>

            <div>
              <label htmlFor="jarvis-whatsapp-authorized-senders" className="mb-1 block text-[11px] font-bold text-zinc-800">
                Authorized WhatsApp senders (E.164, comma-separated)
              </label>
              <textarea
                id="jarvis-whatsapp-authorized-senders"
                rows={2}
                value={Array.isArray(node.data.config.authorizedSenders) ? node.data.config.authorizedSenders.join(', ') : ''}
                placeholder="+2348012345678, +14155550123"
                onChange={(event) => updateNodeConfig(node.id, {
                  authorizedSenders: [...new Set(event.target.value.split(',').map((value) => value.trim()).filter((value) => /^\+[1-9]\d{7,14}$/.test(value)))].slice(0, 100),
                })}
                className="w-full resize-none rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-xs font-mono outline-none focus:border-zinc-900"
              />
              <p className="mt-1 text-[10px] text-zinc-500">WhatsApp commands are rejected unless the sender is explicitly listed.</p>
            </div>

            <fieldset className="space-y-2">
              <legend className="text-[11px] font-bold text-zinc-800">Allowed channels</legend>
              <div className="grid grid-cols-2 gap-2">
                {[
                  { value: 'web', label: 'Web' },
                  { value: 'whatsapp', label: 'WhatsApp' },
                  { value: 'telegram', label: 'Telegram' },
                  { value: 'slack', label: 'Slack' },
                  { value: 'cron', label: 'Scheduled' },
                ].map((channel) => (
                  <label key={channel.value} className="flex items-center gap-1.5 text-[11px] text-zinc-700">
                    <input
                      type="checkbox"
                      checked={jarvisChannels.includes(channel.value)}
                      onChange={(event) => updateNodeConfig(node.id, {
                        channels: event.target.checked
                          ? [...jarvisChannels, channel.value]
                          : jarvisChannels.filter((value) => value !== channel.value),
                      })}
                      className="h-3.5 w-3.5 rounded border-zinc-300 accent-emerald-600"
                    />
                    {channel.label}
                  </label>
                ))}
              </div>
            </fieldset>

            <label className="flex items-start gap-2 text-[11px] leading-relaxed text-zinc-700">
              <input
                type="checkbox"
                checked={node.data.config.requireApprovalForExternal !== false}
                onChange={(event) => updateNodeConfig(node.id, { requireApprovalForExternal: event.target.checked })}
                className="mt-0.5 h-3.5 w-3.5 rounded border-zinc-300 accent-emerald-600"
              />
              Require approval before external actions
            </label>
          </section>
        )}
        {node.data.variant === 'router' && (
          <section className="space-y-2 rounded-lg border border-zinc-200 p-2.5">
            <div>
              <h3 className="text-[11px] font-bold text-zinc-900">Routing Rule</h3>
              <p className="text-[10px] text-zinc-500">Define the expression used to select an output branch.</p>
            </div>
            <input
              aria-label="Routing rule expression"
              value={String(node.data.config.expression ?? '')}
              onChange={(event) => updateNodeConfig(node.id, { expression: event.target.value })}
              placeholder="e.g. confidence >= 0.9"
              className="h-8 w-full rounded-md border border-zinc-300 bg-white px-2 text-xs font-mono text-zinc-800 outline-none focus:border-zinc-900"
            />
          </section>
        )}
        {(node.data.variant === 'router' || node.data.outputs.length > 1) && (
          <section className="pt-2 space-y-2" data-testid="output-branches">
            <div className="flex items-center justify-between">
              <label className="text-[11px] font-bold text-zinc-800">
                Output Branches ({node.data.outputs.length})
              </label>
              <button
                type="button"
                onClick={() => addNodeOutputPort(node.id)}
                disabled={node.data.outputs.length >= 10}
                className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-bold bg-zinc-900 text-white hover:bg-zinc-800 disabled:opacity-40 transition-colors"
              >
                <Plus className="w-3 h-3" />
                <span>Add Branch</span>
              </button>
            </div>
            <div className="space-y-1.5">
              {branches.map((port, idx) => (
                <div
                  key={port.id}
                  className="flex items-center gap-1.5 p-1.5 rounded-lg bg-zinc-50 border border-zinc-300 focus-within:border-zinc-900"
                >
                  <span className="w-5 h-5 rounded bg-white border border-zinc-300 text-[10px] font-mono font-bold text-zinc-600 flex items-center justify-center shrink-0">
                    {idx + 1}
                  </span>
                  <input
                    type="text"
                    aria-label={'Output branch label ' + port.id}
                    value={port.label ?? port.id}
                    onChange={(event) => renameNodeOutputPort(node.id, port.id, event.target.value)}
                    placeholder={`Branch ${idx + 1}`}
                    className="flex-1 min-w-0 px-1.5 py-0.5 text-xs font-mono bg-transparent text-zinc-900 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => removeNodeOutputPort(node.id, port.id)}
                    disabled={node.data.outputs.length <= 1 || port.id === 'fallback' || port.id === 'other'}
                    title="Remove branch"
                    aria-label={'Remove output branch ' + port.id}
                    className="p-1 rounded text-zinc-400 hover:text-rose-600 disabled:opacity-30 transition-colors"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}
      </div>
    </aside>
  );
}
