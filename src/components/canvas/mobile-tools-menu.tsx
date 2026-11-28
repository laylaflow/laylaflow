'use client'

import { MoreHorizontal, LayoutGrid, Sparkles, Bomb, GitCompare, X, Share2, Wand2, Power } from 'lucide-react'
import { formatDistanceToNow } from 'date-fns'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { useAppStore } from '@/lib/store'
import { useBlastRadiusStore } from '@/lib/blast-radius'
import { OPEN_TEMPLATES_EVENT } from './welcome-modal'
import { useReviewModeStore } from '@/lib/review-mode-store'

/** Events the launchers listen for so the phone "More" menu can open them. */
export const TOGGLE_SKETCH_EVENT = 'laylaflow:toggle-sketch'

export interface MobileToolsMenuProps {
  isActive: boolean
  activeBusy: boolean
  onActiveChange: (active: boolean) => void
  canExplain: boolean
  explaining: boolean
  onExplain: () => void
  generating: boolean
  canGenerate: boolean
  onGenerate: () => void
  onShare: () => void
}

/**
 * Phone only. Everything secondary (activate, explain, AI draft, share, templates,
 * sketch, simulate failure, review) lives behind one "More" menu instead of
 * fighting for the top edge of a narrow screen.
 */
export function MobileToolsMenu(props: MobileToolsMenuProps) {
  const selectedWorkflowId = useAppStore(s => s.selectedWorkflowId)
  const selectedNodeId = useAppStore(s => s.selectedNodeId)
  const workflowVersions = useAppStore(s => s.workflowVersions)
  const reviewActive = useReviewModeStore(s => s.active)
  const startReview = useReviewModeStore(s => s.start)
  const stopReview = useReviewModeStore(s => s.stop)
  const failedNodeIds = useBlastRadiusStore(s => s.failedNodeIds)
  const toggleFailure = useBlastRadiusStore(s => s.toggleNode)
  const versions = selectedWorkflowId ? workflowVersions[selectedWorkflowId] ?? [] : []
  const selectedFailed = selectedNodeId ? failedNodeIds.has(selectedNodeId) : false

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="sm" aria-label="More canvas tools" className="h-8 w-8 shrink-0 p-0 text-slate-600">
          <MoreHorizontal className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuItem disabled={!selectedWorkflowId || props.activeBusy} onSelect={() => props.onActiveChange(!props.isActive)}>
          <Power className={props.isActive ? 'h-4 w-4 text-emerald-600' : 'h-4 w-4 text-slate-400'} /> {props.isActive ? 'Active: tap to deactivate' : 'Inactive: tap to activate'}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!props.canExplain || props.explaining} onSelect={props.onExplain}>
          <Sparkles className="h-4 w-4 text-indigo-600" /> {props.explaining ? 'Explaining…' : 'Explain this workflow'}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!props.canGenerate || props.generating} onSelect={props.onGenerate}>
          <Wand2 className="h-4 w-4 text-violet-600" /> {props.generating ? 'Generating…' : 'AI draft from a description'}
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!selectedWorkflowId} onSelect={props.onShare}>
          <Share2 className="h-4 w-4 text-slate-500" /> Copy workflow link
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem disabled={!selectedWorkflowId} onSelect={() => window.dispatchEvent(new Event(OPEN_TEMPLATES_EVENT))}>
          <LayoutGrid className="h-4 w-4 text-violet-600" /> Templates
        </DropdownMenuItem>
        <DropdownMenuItem disabled={!selectedWorkflowId} onSelect={() => window.dispatchEvent(new Event(TOGGLE_SKETCH_EVENT))}>
          <Sparkles className="h-4 w-4 text-violet-600" /> Sketch from a description
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={!selectedNodeId}
          onSelect={() => { if (selectedNodeId) toggleFailure(selectedNodeId, useAppStore.getState().workflowDefinition) }}
        >
          <Bomb className="h-4 w-4 text-rose-600" /> {selectedFailed ? 'Clear simulated failure' : selectedNodeId ? 'Simulate failure on selected node' : 'Simulate failure (select a node)'}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="flex items-center gap-1 text-xs"><GitCompare className="h-3.5 w-3.5" /> Review changes against</DropdownMenuLabel>
        {reviewActive && (
          <DropdownMenuItem onSelect={stopReview}><X className="h-4 w-4" /> Exit review</DropdownMenuItem>
        )}
        {versions.length === 0 ? (
          <DropdownMenuItem disabled className="text-xs">No saved versions yet</DropdownMenuItem>
        ) : versions.slice(0, 8).map(version => (
          <DropdownMenuItem
            key={version.version}
            className="text-xs"
            onSelect={() => startReview(version.definition, `v${version.version}${version.createdAt ? ` · ${formatDistanceToNow(new Date(version.createdAt), { addSuffix: true })}` : ''}`)}
          >
            <span className="flex-1">Version {version.version}</span>
            <span className="ml-2 text-slate-400">{version.createdAt ? formatDistanceToNow(new Date(version.createdAt), { addSuffix: true }) : ''}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
