import React from 'react';
import { Plus, Settings2, Trash2, X } from 'lucide-react';
import { useWorkflowStore } from '../store/useWorkflowStore';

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

  if (!node) return null;

  const isRouter = node.data.variant === 'router';
  const branches = node.data.outputs.map((port, index) => ({
    ...port,
    displayLabel:
      port.label ??
      (port.id === 'fallback' ? 'Fallback' : \`Case \${index + 1}\`),
  }));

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
        <button
          type="button"
          onClick={() => setSelectedNodeId(null)}
          aria-label="Close node inspector"
          className="rounded-md p-1 text-zinc-600 hover:bg-zinc-200"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto p-3.5">
        <section className="space-y-1.5">
          <label className="block text-[10px] font-bold uppercase tracking-wide text-zinc-500">
            Node
          </label>
          <p className="text-sm font-bold text-zinc-900">{node.data.title}</p>
          {node.data.subtitle && (
            <p className="text-xs text-zinc-500">{node.data.subtitle}</p>
          )}
        </section>

        <section className="space-y-1.5">
          <label htmlFor="node-icon-url" className="block text-[10px] font-bold uppercase tracking-wide text-zinc-500">
            Integration icon path
          </label>
          <input
            id="node-icon-url"
            value={String(node.data.config.iconUrl ?? '')}
            onChange={(event) =>
              updateNodeConfig(node.id, { iconUrl: event.target.value })
            }
            placeholder="/integrations/stripe.svg"
            className="h-8 w-full rounded-md border border-zinc-300 px-2 text-xs font-mono text-zinc-800 outline-none focus:border-zinc-900"
          />
          <p className="text-[10px] text-zinc-500">
            Use an asset under /integrations, for example /integrations/slack.svg.
          </p>
        </section>

        {isRouter && (
          <>
            <section className="space-y-1.5">
              <label htmlFor="router-expression" className="block text-[10px] font-bold uppercase tracking-wide text-zinc-500">
                Routing expression
              </label>
              <textarea
                id="router-expression"
                rows={3}
                value={String(node.data.config.expression ?? '')}
                onChange={(event) =>
                  updateNodeConfig(node.id, { expression: event.target.value })
                }
                placeholder="payload.intent === 'refund'"
                className="w-full resize-y rounded-md border border-zinc-300 p-2 text-xs font-mono text-zinc-800 outline-none focus:border-zinc-900"
              />
            </section>

            <section className="space-y-2" aria-label="Branch outputs">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-xs font-bold text-zinc-900">Branch outputs</h3>
                  <p className="text-[10px] text-zinc-500">Each branch has its own connection port.</p>
                </div>
                <button
                  type="button"
                  onClick={() => addRouterBranch(node.id)}
                  className="inline-flex items-center gap-1 rounded-md border border-zinc-900 bg-zinc-900 px-2 py-1 text-[10px] font-bold text-white hover:bg-zinc-700"
                >
                  <Plus className="h-3 w-3" />
                  Add case
                </button>
              </div>

              <div className="space-y-1.5">
                {branches.map((branch) => (
                  <div
                    key={branch.id}
                    className="flex items-center gap-1.5 rounded-md border border-zinc-200 bg-white p-1.5"
                  >
                    <span className="h-2 w-2 shrink-0 rounded-full bg-amber-400" />
                    <input
                      aria-label={\`Branch label \${branch.id}\`}
                      value={branch.displayLabel}
                      onChange={(event) =>
                        updateRouterBranch(node.id, branch.id, event.target.value)
                      }
                      className="h-7 min-w-0 flex-1 bg-transparent px-1 text-xs text-zinc-800 outline-none"
                    />
                    <span className="max-w-16 truncate text-[9px] font-mono text-zinc-400">
                      {branch.id}
                    </span>
                    {branch.id !== 'fallback' && (
                      <button
                        type="button"
                        onClick={() => removeRouterBranch(node.id, branch.id)}
                        aria-label={\`Remove branch \${branch.displayLabel}\`}
                        className="rounded p-1 text-zinc-400 hover:bg-rose-50 hover:text-rose-600"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
              {!branches.some((branch) => branch.id === 'fallback') && (
                <p className="text-[10px] text-amber-700">
                  A Fallback output is added automatically when you add a case.
                </p>
              )}
            </section>
          </>
        )}
      </div>
    </aside>
  );
}
