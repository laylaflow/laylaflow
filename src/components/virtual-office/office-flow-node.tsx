'use client'

// Renderer for a single Office node on the studio canvas, plus the
// nodeTypes registry ReactFlow requires. Pure presentation: the node
// reads its type, label, config and live execution status from flow data.

import { Handle, Position, type NodeProps } from '@xyflow/react'
import { NODE_COLORS, type FlowNode } from './office-flow-model'

export function OfficeFlowNode({ data, selected }: NodeProps<FlowNode>) {
  const isBinaryBranch = data.officeType === 'condition' || data.officeType === 'decision'
  const executionTone = data.executionStatus === 'succeeded' ? 'border-emerald-400 ring-1 ring-emerald-400/30'
    : data.executionStatus === 'running' ? 'border-cyan-300 ring-2 ring-cyan-300/40 shadow-cyan-950/40'
    : data.executionStatus === 'failed' ? 'border-rose-400 ring-2 ring-rose-400/30 shadow-rose-950/40'
    : data.executionStatus === 'waiting_approval' ? 'border-amber-300 ring-2 ring-amber-300/30'
    : data.executionStatus === 'skipped' ? 'border-slate-500 opacity-60'
    : ''
  const isSwitch = data.officeType === 'switch'
  const isClassifier = data.officeType === 'classifier'
  const routes = isSwitch
    ? (Array.isArray(data.config.cases) ? data.config.cases : []).slice(0, 20).map((entry, index) => ({
      id: `case_${index + 1}`, label: entry && typeof entry === 'object' && 'label' in entry ? String(entry.label) : `Case ${index + 1}`,
    }))
    : isClassifier
      ? (Array.isArray(data.config.rules) ? data.config.rules : []).slice(0, 20).map((entry, index) => ({
        id: `case_${index + 1}`, label: entry && typeof entry === 'object' && 'label' in entry ? String(entry.label) : `Rule ${index + 1}`,
      }))
      : []
  return (
    <div className={`min-w-[190px] rounded-xl border px-3 py-2.5 shadow-xl ${NODE_COLORS[data.officeType]} ${executionTone} ${selected ? 'ring-2 ring-violet-300 shadow-violet-950/40' : ''}`}>
      <Handle type="target" position={Position.Top} id="input" title="Input" className="!h-2.5 !w-2.5 !border-2 !border-slate-950 !bg-cyan-300" />
      <div className="flex items-center justify-between gap-2"><p className="text-[9px] font-semibold uppercase tracking-[.14em] text-slate-400">{data.officeType.replaceAll('_', ' ')}</p>{data.executionStatus && <span className={`rounded px-1.5 py-0.5 text-[8px] uppercase tracking-[.1em] ${data.executionStatus === 'succeeded' ? 'bg-emerald-300/15 text-emerald-200' : data.executionStatus === 'failed' ? 'bg-rose-300/15 text-rose-200' : data.executionStatus === 'waiting_approval' ? 'bg-amber-300/15 text-amber-200' : data.executionStatus === 'running' ? 'bg-cyan-300/15 text-cyan-100' : 'bg-slate-700 text-slate-300'}`}>{data.executionStatus.replaceAll('_',' ')}</span>}</div>
      <p className="mt-1 text-xs font-semibold text-white">{data.label}</p>
      {isBinaryBranch ? (
        <div className="relative mt-3 h-6 text-[9px]">
          <span className="absolute left-[12%] top-1 text-emerald-300">True</span><span className="absolute right-[8%] top-1 text-rose-300">False</span>
          <Handle type="source" position={Position.Bottom} id="true" title="True output" style={{ left: '25%' }} className="!h-2.5 !w-2.5 !border-2 !border-slate-950 !bg-emerald-300" />
          <Handle type="source" position={Position.Bottom} id="false" title="False output" style={{ left: '75%' }} className="!h-2.5 !w-2.5 !border-2 !border-slate-950 !bg-rose-300" />
        </div>
      ) : isSwitch || isClassifier ? (
        <div className="relative mt-3 h-8">
          {routes.map((route, index) => <span key={route.id} className="absolute top-0 max-w-[70px] -translate-x-1/2 truncate text-[8px] text-amber-200" style={{ left: `${((index + 1) / (routes.length + 2)) * 100}%` }}>{route.label}</span>)}
          <span className="absolute right-0 top-0 text-[8px] text-slate-400">Default</span>
          {routes.map((route, index) => <Handle key={route.id} type="source" position={Position.Bottom} id={route.id} title={route.label} style={{ left: `${((index + 1) / (routes.length + 2)) * 100}%` }} className="!h-2.5 !w-2.5 !border-2 !border-slate-950 !bg-amber-300" />)}
          <Handle type="source" position={Position.Bottom} id="default" title="Default output" style={{ left: '94%' }} className="!h-2.5 !w-2.5 !border-2 !border-slate-950 !bg-slate-400" />
        </div>
      ) : (
        <div className="relative mt-3 h-5"><span className="text-[8px] text-violet-200">OUTPUT</span><Handle type="source" position={Position.Bottom} id="output" title="Output" className="!h-2.5 !w-2.5 !border-2 !border-slate-950 !bg-violet-300" /></div>
      )}
    </div>
  )
}

export const officeNodeTypes = { officeStep: OfficeFlowNode }
