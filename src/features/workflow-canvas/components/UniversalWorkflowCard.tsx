import React, { memo } from 'react';
import {
  Webhook,
  Sparkles,
  GitBranch,
  Database,
  CreditCard,
  MessageSquare,
  Cpu,
  HardDrive,
  Search,
  UserCheck,
  Check,
  X,
  Play,
  Trash2,
} from 'lucide-react';
import { UniversalNodeData } from '../types/workflow-node';

const ICON_REGISTRY: Record<string, React.ReactNode> = {
  webhook: <Webhook className="w-6 h-6 text-zinc-900" />,
  ai: <Sparkles className="w-5 h-5 text-indigo-600" />,
  router: <GitBranch className="w-6 h-6 text-zinc-900" />,
  crm: <Database className="w-6 h-6 text-zinc-900" />,
  stripe: <span className="text-xl font-black tracking-tighter text-zinc-900">S</span>,
  slack: <MessageSquare className="w-6 h-6 text-zinc-900" />,
  model: <Cpu className="w-4 h-4 text-zinc-800" />,
  memory: <HardDrive className="w-4 h-4 text-zinc-800" />,
  tool: <Search className="w-4 h-4 text-zinc-800" />,
  human: <UserCheck className="w-5 h-5 text-orange-600" />,
};

const ACCENT_TAB_COLORS: Record<NonNullable<UniversalNodeData['accentColor']>, string> = {
  emerald: 'bg-emerald-500',
  indigo: 'bg-indigo-500',
  amber: 'bg-amber-400',
  orange: 'bg-orange-500',
  slate: 'bg-zinc-900',
};

interface UniversalWorkflowCardProps {
  data: UniversalNodeData;
  selected?: boolean;
  onSelect?: (id: string) => void;
  onRunNode?: (id: string) => void;
  onDeleteNode?: (id: string) => void;
  onApprove?: (id: string, approved: boolean) => void;
}

export const UniversalWorkflowCard = memo(function UniversalWorkflowCard({
  data,
  selected = false,
  onSelect,
  onRunNode,
  onDeleteNode,
  onApprove,
}: UniversalWorkflowCardProps) {
  const renderNodeIcon = (nodeData: UniversalNodeData) => {
    const configuredIcon = nodeData.config?.iconUrl;
    if (
      typeof configuredIcon === 'string' &&
      /^\/integrations\/[a-z0-9-]+\.svg$/i.test(configuredIcon)
    ) {
      return (
        <img
          src={configuredIcon}
          alt={nodeData.title}
          className="w-6 h-6 object-contain"
        />
      );
    }
    return ICON_REGISTRY[nodeData.iconKey] ?? (
      <Sparkles className="w-5 h-5 text-zinc-900" />
    );
  };
  const icon = renderNodeIcon(data);
  const ringClass = selected ? 'ring-2 ring-zinc-900 ring-offset-2 ring-offset-[#F4F5F7]' : '';

  return (
    <div
      onClick={() => onSelect?.(data.id)}
      className="group relative flex flex-col items-center select-none font-sans"
    >
      {/* Minimal Floating Quick-Action Toolbar on Hover */}
      <div
        data-nodrag="true"
        onPointerDown={(e) => e.stopPropagation()}
        className="
          absolute -top-7 opacity-0 group-hover:opacity-100 transition-opacity z-20
          flex items-center gap-0.5 px-1.5 py-0.5 rounded-md
          bg-white border border-zinc-900 text-zinc-800
        "
      >
        <button
          type="button"
          onClick={() => onRunNode?.(data.id)}
          className="p-1 hover:text-emerald-600"
          title="Test step"
        >
          <Play className="w-3 h-3" />
        </button>
        <button
          type="button"
          onClick={() => onDeleteNode?.(data.id)}
          className="p-1 hover:text-rose-600"
          title="Remove node"
        >
          <Trash2 className="w-3 h-3" />
        </button>
      </div>

      {/* 1. SATELLITE SUB-NODE (Circular Tile: Model, Memory, Tool) */}
      {data.variant === 'satellite' && (
        <>
          <div
            className={`
              w-12 h-12 rounded-full bg-white border-[1.5px] border-zinc-900
              flex items-center justify-center cursor-grab active:cursor-grabbing
              ${ringClass}
            `}
          >
            {icon}
          </div>
          <span className="mt-1.5 text-[11px] font-semibold text-zinc-800 text-center">
            {data.title}
          </span>
        </>
      )}

      {/* 2. AI ORCHESTRATOR HUB (Split-Tone Architectural Card + Bottom Sub-Ports) */}
      {data.variant === 'ai_hub' && (
        <div
          className={`
            w-[248px] rounded-xl bg-white border-[1.5px] border-zinc-900 overflow-hidden
            cursor-grab active:cursor-grabbing ${ringClass}
          `}
        >
          {/* Top Tinted Header Zone */}
          <div className="bg-indigo-50/80 px-3.5 py-2.5 border-b border-zinc-900 flex items-start gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-white border border-zinc-900 flex items-center justify-center shrink-0 mt-0.5">
              {icon}
            </div>
            <div className="min-w-0">
              <h3 className="text-xs font-bold text-zinc-900 truncate">{data.title}</h3>
              {data.subtitle && (
                <p className="text-[11px] text-zinc-600 truncate">{data.subtitle}</p>
              )}
              {data.badgeText && (
                <span className="inline-block mt-1.5 px-2 py-0.5 text-[10px] font-mono font-medium rounded border border-zinc-300 bg-white text-zinc-800">
                  {data.badgeText}
                </span>
              )}
            </div>
          </div>

          {/* Bottom Sub-Port Labels Row */}
          <div className="px-4 py-2 bg-white flex items-center justify-between text-[11px] font-semibold text-zinc-700">
            {(data.subPorts ?? []).map((sp) => (
              <span key={sp.id}>{sp.label}</span>
            ))}
          </div>
        </div>
      )}

      {/* 3. HUMAN-IN-THE-LOOP APPROVAL CARD */}
      {data.variant === 'human_approval' && (
        <>
          <div
            className={`
              relative w-[224px] rounded-xl bg-white border-[1.5px] border-zinc-900 overflow-hidden
              cursor-grab active:cursor-grabbing ${ringClass}
            `}
          >
            {/* Left Orange Accent Tab */}
            <div className="absolute left-0 top-0 bottom-0 w-1.5 bg-orange-500 border-r border-zinc-900" />

            <div className="pl-4 pr-3 py-2.5">
              <div className="flex items-center gap-2">
                <div className="w-7 h-7 rounded-full bg-orange-100 border border-zinc-900 flex items-center justify-center shrink-0">
                  {icon}
                </div>
                <div className="min-w-0">
                  <p className="text-[11px] font-bold text-zinc-900 truncate">
                    {String(data.config.reviewer ?? 'Sarah Jenkins (Ops)')}
                  </p>
                  {data.badgeText && (
                    <span className="inline-block px-1.5 py-0.2 text-[10px] font-mono rounded bg-zinc-100 border border-zinc-300 text-zinc-700">
                      {data.badgeText}
                    </span>
                  )}
                </div>
              </div>

              {/* Inline Interactive Approve / Reject Triggers */}
              <div
                data-nodrag="true"
                onPointerDown={(e) => e.stopPropagation()}
                className="mt-2.5 grid grid-cols-2 gap-1.5"
              >
                <button
                  type="button"
                  onClick={() => onApprove?.(data.id, true)}
                  className="flex items-center justify-center gap-1 py-1 px-2 rounded-md text-[11px] font-semibold bg-emerald-50 text-emerald-800 border border-emerald-600 hover:bg-emerald-100 transition-colors"
                >
                  <Check className="w-3 h-3" /> Approve
                </button>
                <button
                  type="button"
                  onClick={() => onApprove?.(data.id, false)}
                  className="flex items-center justify-center gap-1 py-1 px-2 rounded-md text-[11px] font-semibold bg-rose-50 text-rose-800 border border-rose-600 hover:bg-rose-100 transition-colors"
                >
                  <X className="w-3 h-3" /> Reject
                </button>
              </div>
            </div>
          </div>

          <div className="mt-2 text-center">
            <p className="text-xs font-bold text-zinc-900">{data.title}</p>
            {data.subtitle && <p className="text-[11px] text-zinc-500">{data.subtitle}</p>}
          </div>
        </>
      )}

      {/* 4. TRIGGER / ACTION / ROUTER ARCHITECTURAL TILE */}
      {(data.variant === 'trigger' || data.variant === 'action' || data.variant === 'router') && (
        <>
          <div
            style={{
              height: `${Math.max(
                96,
                Math.max(data.inputs.length, data.outputs.length, 1) > 2
                  ? Math.max(data.inputs.length, data.outputs.length, 1) * 28 + 16
                  : 96
              )}px`,
            }}
            className={`
              relative w-[112px] bg-white border-[1.5px] border-zinc-900 overflow-hidden
              flex flex-col items-center justify-center cursor-grab active:cursor-grabbing
              ${data.variant === 'trigger' ? 'rounded-l-2xl rounded-r-xl' : 'rounded-xl'}
              ${ringClass}
            `}
          >
            {/* Left Color-Coded Edge Tab for Triggers */}
            {data.variant === 'trigger' && (
              <div
                className={`absolute left-0 top-0 bottom-0 w-1.5 border-r border-zinc-900 ${
                  ACCENT_TAB_COLORS[data.accentColor ?? 'emerald']
                }`}
              />
            )}

            {/* Top Amber Diamond Cap for Routers */}
            {data.variant === 'router' && (
              <div className="absolute -top-2 w-3.5 h-3.5 rotate-45 bg-amber-400 border border-zinc-900" />
            )}

            <div className="flex flex-col items-center justify-center px-2 text-center">
              {icon}
              {data.badgeText && (
                <span className="mt-1.5 px-1.5 py-0.5 text-[9px] font-mono font-semibold rounded bg-emerald-50 text-emerald-800 border border-emerald-300">
                  {data.badgeText}
                </span>
              )}
              {data.variant === 'router' && Boolean(data.config.expression) && (
                <span className="mt-1 text-[9px] font-mono text-zinc-600 leading-tight line-clamp-2">
                  {String(data.config.expression)}
                </span>
              )}
            </div>
          </div>

          {/* External Title & Subtitle Below Tile */}
          <div className="mt-2 text-center max-w-[140px]">
            <p className="text-xs font-bold text-zinc-900 leading-tight">{data.title}</p>
            {data.subtitle && (
              <p className="text-[11px] text-zinc-500 mt-0.5 truncate">{data.subtitle}</p>
            )}
          </div>
        </>
      )}
    </div>
  );
});
