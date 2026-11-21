'use client'

import { useState, useCallback } from 'react'
import { useReactFlow } from '@xyflow/react'
import { toast } from 'sonner'
import { NODE_CATEGORIES } from '@/lib/node-config'
import { type NodeTypeConfig, type WorkflowNode } from '@/lib/types'
import { resolveCanvasDropConfig } from '@/lib/canvas-graph'
import { useAppStore } from '@/lib/store'
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Input } from '@/components/ui/input'
import { Search, GripVertical } from 'lucide-react'
import {
  Zap,
  ArrowRight,
  GitBranch,
  Brain,
  Wand2,
  Code,
  Repeat,
  Timer,
  Merge,
  Hourglass,
  Plug,
  Webhook,
  Clock,
  Play,
  Globe,
  Mail,
  MessageSquare,
  Database,
  FileEdit,
  Bot,
  Sparkles,
  Search as SearchIcon,
  Braces,
  Puzzle,
  Table2,
  GitPullRequest,
  CalendarPlus,
  LifeBuoy,
} from 'lucide-react'
import { cn } from '@/lib/utils'

const ICON_MAP: Record<string, React.ComponentType<{ className?: string; style?: React.CSSProperties }>> = {
  Zap,
  Webhook,
  Clock,
  Play,
  ArrowRight,
  Globe,
  Mail,
  MessageSquare,
  Database,
  FileEdit,
  Brain,
  Bot,
  Sparkles,
  Search: SearchIcon,
  GitBranch,
  Repeat,
  Merge,
  Timer,
  Wand2,
  Code,
  Braces,
  Hourglass,
  Plug,
  Table2,
  GitPullRequest,
  CalendarPlus,
  LifeBuoy,
  Variable: Puzzle,
}

const CATEGORY_ICON_MAP: Record<string, React.ComponentType<{ className?: string }>> = {
  Zap,
  ArrowRight,
  Brain,
  GitBranch,
  Wand2,
}

interface NodePaletteProps {
  className?: string
}

export function NodePalette({ className }: NodePaletteProps) {
  const [search, setSearch] = useState('')
  const { screenToFlowPosition } = useReactFlow()
  const addNode = useAppStore(s => s.addNode)
  const setSelectedNode = useAppStore(s => s.setSelectedNode)

  // Click / tap / Enter alternative to drag-and-drop. HTML5 drag does not fire
  // from touch screens, so this is the only way to add nodes on a phone.
  const addNodeToCanvas = useCallback((nodeConfig: NodeTypeConfig) => {
    // Re-resolve against the catalog exactly like a drop does.
    const config = resolveCanvasDropConfig(JSON.stringify({ type: nodeConfig.type }))
    if (!config) {
      toast.error('Node could not be added', { description: 'Choose a supported node from the LaylaFlow node library.' })
      return
    }
    const pane = document.querySelector('.react-flow')?.getBoundingClientRect()
    const centre = pane
      ? { x: pane.left + pane.width / 2, y: pane.top + pane.height / 2 }
      : { x: window.innerWidth / 2, y: window.innerHeight / 2 }
    // Stagger successive nodes so they don't stack on the same spot.
    const stagger = (useAppStore.getState().workflowDefinition.nodes.length % 6) * 24
    const newNode: WorkflowNode = {
      id: `node-${crypto.randomUUID()}`,
      type: config.type,
      position: screenToFlowPosition({ x: centre.x - 80 + stagger, y: centre.y - 30 + stagger }),
      data: structuredClone(config.defaultData),
    }
    addNode(newNode)
    setSelectedNode(newNode.id)
  }, [addNode, screenToFlowPosition, setSelectedNode])

  const filteredCategories = NODE_CATEGORIES.map(cat => ({
    ...cat,
    nodeTypes: cat.nodeTypes.filter(
      nt => !nt.hidden && (
        nt.label.toLowerCase().includes(search.toLowerCase()) ||
        nt.description.toLowerCase().includes(search.toLowerCase()) ||
        nt.type.toLowerCase().includes(search.toLowerCase())
      ),
    ),
  })).filter(cat => cat.nodeTypes.length > 0)

  const onDragStart = useCallback(
    (event: React.DragEvent, nodeConfig: NodeTypeConfig) => {
      event.dataTransfer.setData(
        'application/reactflow',
        JSON.stringify({
          type: nodeConfig.type,
          label: nodeConfig.label,
          defaultData: nodeConfig.defaultData,
          color: nodeConfig.color,
          icon: nodeConfig.icon,
        })
      )
      event.dataTransfer.effectAllowed = 'move'
    },
    []
  )

  return (
    <div className={cn('flex flex-col h-full', className)}>
      {/* Header */}
      <div className="px-3 pt-3 pb-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2.5">
          Node Palette
        </h2>
        <div className="relative">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
          <Input
            placeholder="Search nodes..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="h-8 pl-8 text-xs bg-slate-50 border-slate-200 focus-visible:ring-emerald-500/30"
          />
        </div>
      </div>

      {/* Node categories */}
      {/* The scroll area lays its content out as a table that grows to the widest child; force normal block layout so rows fit the panel and long text truncates. */}
      <ScrollArea className="flex-1 px-1 [&_[data-radix-scroll-area-viewport]>div]:!block">
        <Accordion
          type="multiple"
          defaultValue={['Triggers', 'Actions', 'AI & LLM', 'Logic & Flow', 'Transform']}
          className="w-full"
        >
          {filteredCategories.map(category => {
            const CategoryIcon = CATEGORY_ICON_MAP[category.icon] || Puzzle
            return (
              <AccordionItem key={category.label} value={category.label} className="border-b-0">
                <AccordionTrigger className="py-2 px-3 text-xs font-semibold text-slate-700 hover:no-underline hover:text-slate-900">
                  <div className="flex items-center gap-2">
                    <CategoryIcon className="w-3.5 h-3.5 text-slate-500" />
                    <span>{category.label}</span>
                    <span className="text-[10px] text-slate-400 font-normal">
                      ({category.nodeTypes.length})
                    </span>
                  </div>
                </AccordionTrigger>
                <AccordionContent className="pb-2">
                  <div className="flex flex-col gap-1 px-1">
                    {category.nodeTypes.map((nodeConfig, idx) => {
                      const NodeIcon = ICON_MAP[nodeConfig.icon] || Puzzle
                      return (
                        <div
                          key={`${nodeConfig.type}-${idx}`}
                          draggable
                          role="button"
                          tabIndex={0}
                          title="Drag onto the canvas, or click to add"
                          onDragStart={(e) => onDragStart(e, nodeConfig)}
                          onClick={() => addNodeToCanvas(nodeConfig)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault()
                              addNodeToCanvas(nodeConfig)
                            }
                          }}
                          className="flex items-start gap-2.5 rounded-md border border-transparent p-2 cursor-grab active:cursor-grabbing hover:bg-slate-50 hover:border-slate-200 transition-colors group"
                        >
                          <div className="flex items-center justify-center w-7 h-7 rounded-md shrink-0 mt-0.5"
                            style={{ backgroundColor: `${nodeConfig.color}15` }}
                          >
                            <NodeIcon
                              className="w-3.5 h-3.5"
                              style={{ color: nodeConfig.color }}
                            />
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="text-xs font-medium text-slate-800 truncate">
                              {nodeConfig.label}
                            </div>
                            <div className="text-[10px] text-slate-500 truncate mt-0.5">
                              {nodeConfig.description}
                            </div>
                          </div>
                          <GripVertical className="w-3.5 h-3.5 text-slate-300 opacity-0 group-hover:opacity-100 transition-opacity shrink-0 mt-1" />
                        </div>
                      )
                    })}
                  </div>
                </AccordionContent>
              </AccordionItem>
            )
          })}
        </Accordion>
        {filteredCategories.length === 0 && (
          <div className="px-3 py-8 text-center">
            <p className="text-xs text-slate-400">No nodes match your search.</p>
          </div>
        )}
      </ScrollArea>
    </div>
  )
}
