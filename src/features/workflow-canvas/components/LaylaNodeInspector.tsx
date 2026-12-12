import React from 'react';
import { Plus, Settings2, Trash2, X } from 'lucide-react';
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

export function LaylaNodeInspector(props: RouterBranchBuilderProps) {
  return <RouterBranchBuilder {...props} />;
}
