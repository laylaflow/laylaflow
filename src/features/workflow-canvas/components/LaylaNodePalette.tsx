import React, { useState } from 'react';
import {
  Plus,
  X,
  Webhook,
  Sparkles,
  GitBranch,
  Database,
  MessageSquare,
  Cpu,
  HardDrive,
  UserCheck,
  GripVertical,
} from 'lucide-react';
import { NODE_CATALOG, NodeCatalogItem } from '../utils/nodeCatalog';
import { useWorkflowStore } from '../store/useWorkflowStore';

const PALETTE_ICONS: Record<string, React.ReactNode> = {
  webhook: <Webhook className="w-4 h-4 text-emerald-700" />,
  ai: <Sparkles className="w-4 h-4 text-indigo-700" />,
  model: <Cpu className="w-4 h-4 text-zinc-700" />,
  memory: <HardDrive className="w-4 h-4 text-zinc-700" />,
  router: <GitBranch className="w-4 h-4 text-amber-700" />,
  human: <UserCheck className="w-4 h-4 text-orange-700" />,
  crm: <Database className="w-4 h-4 text-zinc-800" />,
  slack: <MessageSquare className="w-4 h-4 text-zinc-800" />,
};

export function LaylaNodePalette() {
  const [isOpen, setIsOpen] = useState(false);
  const [filter, setFilter] = useState('');

  const pendingInsertEdgeId = useWorkflowStore((s) => s.pendingInsertEdgeId);
  const setPendingInsertEdgeId = useWorkflowStore((s) => s.setPendingInsertEdgeId);
  const insertNodeOnEdge = useWorkflowStore((s) => s.insertNodeOnEdge);

  const drawerVisible = isOpen || Boolean(pendingInsertEdgeId);

  const handleDragStart = (e: React.DragEvent, item: NodeCatalogItem) => {
    e.dataTransfer.setData('application/laylaflow-node', JSON.stringify(item));
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleItemClick = (item: NodeCatalogItem) => {
    if (pendingInsertEdgeId) {
      insertNodeOnEdge(pendingInsertEdgeId, item);
      setIsOpen(false);
    }
  };

  const categories = ['Triggers', 'AI Architecture', 'Flow & Branching', 'Data & Execution'] as const;
  const filteredCatalog = NODE_CATALOG.filter(
    (item) =>
      item.title.toLowerCase().includes(filter.toLowerCase()) ||
      item.subtitle.toLowerCase().includes(filter.toLowerCase())
  );

  return (
    <>
      {/* Collapsed Floating '+' Trigger Button (Left Edge) */}
      {!drawerVisible && (
        <button
          type="button"
          onClick={() => setIsOpen(true)}
          title="Open Node Palette"
          className="fixed left-4 top-20 z-30 flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white border-[1.5px] border-zinc-900 text-xs font-bold text-zinc-900 hover:bg-zinc-900 hover:text-white transition-colors"
        >
          <Plus className="w-4 h-4 stroke-[2.5]" />
          <span>Add Node</span>
        </button>
      )}

      {/* Expanded Architectural Drawer */}
      {drawerVisible && (
        <aside className="fixed left-4 top-20 bottom-6 w-64 z-30 rounded-xl bg-white border-[1.5px] border-zinc-900 flex flex-col overflow-hidden font-sans">
          {/* Header */}
          <div className="px-3.5 py-2.5 border-b border-zinc-900 bg-zinc-50 flex items-center justify-between">
            <div>
              <h2 className="text-xs font-extrabold text-zinc-900">
                {pendingInsertEdgeId ? 'Insert Step on Wire' : 'Node Palette'}
              </h2>
              <p className="text-[10px] text-zinc-500">
                {pendingInsertEdgeId
                  ? 'Click any tile to splice into wire'
                  : 'Drag any tile onto canvas'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setIsOpen(false);
                setPendingInsertEdgeId(null);
              }}
              className="p-1 rounded-md text-zinc-600 hover:bg-zinc-200 hover:text-zinc-900"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Search Filter */}
          <div className="p-2.5 border-b border-zinc-200">
            <input
              type="text"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder="Filter components..."
              className="w-full px-2.5 py-1.5 text-xs rounded-lg bg-zinc-100 border border-zinc-300 text-zinc-900 focus:outline-none focus:border-zinc-900"
            />
          </div>

          {/* Categorized Draggable Tiles */}
          <div className="flex-1 overflow-y-auto p-2.5 space-y-4">
            {categories.map((cat) => {
              const items = filteredCatalog.filter(
                (i) =>
                  i.categoryLabel === cat &&
                  (!pendingInsertEdgeId || (i.variant !== 'trigger' && i.variant !== 'satellite'))
              );
              if (items.length === 0) return null;

              return (
                <div key={cat}>
                  <p className="text-[10px] font-mono font-bold uppercase tracking-wider text-zinc-400 px-1 mb-1.5">
                    {cat}
                  </p>
                  <div className="space-y-1.5">
                    {items.map((item) => (
                      <div
                        key={item.templateId}
                        draggable={!pendingInsertEdgeId}
                        onDragStart={(e) => handleDragStart(e, item)}
                        onClick={() => handleItemClick(item)}
                        className="group flex items-center gap-2.5 p-2 rounded-lg bg-white border border-zinc-300 hover:border-zinc-900 cursor-grab active:cursor-grabbing transition-colors"
                      >
                        <div className="w-7 h-7 rounded-md bg-zinc-100 border border-zinc-300 flex items-center justify-center shrink-0">
                          {PALETTE_ICONS[item.iconKey]}
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="text-xs font-bold text-zinc-900 truncate">
                            {item.title}
                          </p>
                          <p className="text-[10px] text-zinc-500 truncate">
                            {item.subtitle}
                          </p>
                        </div>
                        <GripVertical className="w-3.5 h-3.5 text-zinc-300 group-hover:text-zinc-600 shrink-0" />
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </aside>
      )}
    </>
  );
}
