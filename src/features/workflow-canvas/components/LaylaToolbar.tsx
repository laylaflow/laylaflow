import React, { useState, useRef, useEffect } from 'react';
import { useReactFlow } from '@xyflow/react';
import {
  Undo2,
  Redo2,
  Search,
  Play,
  Share2,
  Rocket,
  Loader2,
  Check,
  Layers,
  X,
} from 'lucide-react';
import { useWorkflowStore } from '../store/useWorkflowStore';

// Ctrl/Cmd+Z should not undo canvas changes while the user is typing in a text field.
const isTextEntryTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
};

export function LaylaToolbar() {
  const { zoomIn, zoomOut, fitView, setCenter, getZoom } = useReactFlow();
  const [zoomPercent, setZoomPercent] = useState(100);
  const [searchOpen, setSearchOpen] = useState(false);
  const [copiedShare, setCopiedShare] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const workflowName = useWorkflowStore((s) => s.workflowName);
  const setWorkflowName = useWorkflowStore((s) => s.setWorkflowName);
  const version = useWorkflowStore((s) => s.version);
  const isLive = useWorkflowStore((s) => s.isLive);
  const isRunningTest = useWorkflowStore((s) => s.isRunningTest);
  const nodes = useWorkflowStore((s) => s.nodes);
  const searchQuery = useWorkflowStore((s) => s.searchQuery);
  const setSearchQuery = useWorkflowStore((s) => s.setSearchQuery);
  const setSelectedNodeId = useWorkflowStore((s) => s.setSelectedNodeId);
  const canUndo = useWorkflowStore((s) => s.past.length > 0);
  const canRedo = useWorkflowStore((s) => s.future.length > 0);
  const undo = useWorkflowStore((s) => s.undo);
  const redo = useWorkflowStore((s) => s.redo);
  const runWorkflowTest = useWorkflowStore((s) => s.runWorkflowTest);
  const deployWorkflow = useWorkflowStore((s) => s.deployWorkflow);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const modifier = e.metaKey || e.ctrlKey;
      if (!modifier) return;
      const key = e.key.toLowerCase();

      if (key === 'k') {
        e.preventDefault();
        setSearchOpen(true);
        setTimeout(() => searchInputRef.current?.focus(), 20);
        return;
      }

      if (isTextEntryTarget(e.target)) return;

      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if ((key === 'z' && e.shiftKey) || key === 'y') {
        e.preventDefault();
        redo();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [undo, redo]);

  const filteredNodes = searchQuery.trim()
    ? nodes.filter(
        (n) =>
          n.data.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
          (n.data.subtitle ?? '').toLowerCase().includes(searchQuery.toLowerCase())
      )
    : [];

  const handleSelectSearchResult = (nodeId: string) => {
    const target = nodes.find((n) => n.id === nodeId);
    if (!target) return;
    setCenter(target.position.x + 80, target.position.y + 50, { zoom: 1.1, duration: 400 });
    setZoomPercent(110);
    setSelectedNodeId(nodeId);
    setSearchOpen(false);
    setSearchQuery('');
  };

  const handleShare = () => {
    navigator.clipboard?.writeText(window.location.href);
    setCopiedShare(true);
    setTimeout(() => setCopiedShare(false), 1800);
  };

  return (
    <header className="pointer-events-none fixed top-4 inset-x-4 z-40 flex items-center justify-between gap-3 font-sans">
      {/* 1. LEFT CLUSTER: Brand + Editable Breadcrumb + Live Badge */}
      <div className="pointer-events-auto flex items-center gap-2.5 px-3 py-1.5 rounded-xl bg-white border-[1.5px] border-zinc-900">
        <div className="flex items-center gap-1.5 font-extrabold text-xs tracking-tight text-zinc-900">
          <span className="w-5 h-5 rounded-md bg-zinc-900 text-white flex items-center justify-center">
            <Layers className="w-3.5 h-3.5" />
          </span>
          <span>LaylaFlow</span>
        </div>

        <span className="text-zinc-300 text-xs">/</span>
        <span className="text-xs text-zinc-500 hidden sm:inline">Workflows</span>
        <span className="text-zinc-300 text-xs hidden sm:inline">/</span>

        <input
          type="text"
          value={workflowName}
          onChange={(e) => setWorkflowName(e.target.value)}
          aria-label="Workflow name"
          className="text-xs font-bold text-zinc-900 bg-transparent border-b border-transparent hover:border-zinc-300 focus:border-zinc-900 focus:outline-none max-w-[190px] truncate"
        />

        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[10px] font-mono font-semibold bg-emerald-50 text-emerald-800 border border-emerald-400">
          <span className={`w-1.5 h-1.5 rounded-full ${isLive ? 'bg-emerald-500' : 'bg-zinc-400'}`} />
          Live · {version}
        </span>
      </div>

      {/* 2. CENTER CLUSTER: Undo, Redo, Zoom, Search, Run Test */}
      <div className="pointer-events-auto relative flex items-center gap-1 px-2 py-1.5 rounded-xl bg-white border-[1.5px] border-zinc-900">
        <button
          type="button"
          onClick={undo}
          disabled={!canUndo}
          title="Undo (Ctrl+Z)"
          className="flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-semibold text-zinc-800 hover:bg-zinc-100 disabled:opacity-35 disabled:pointer-events-none transition-colors"
        >
          <Undo2 className="w-3.5 h-3.5" />
          <span className="hidden md:inline">Undo</span>
        </button>

        <button
          type="button"
          onClick={redo}
          disabled={!canRedo}
          title="Redo (Ctrl+Shift+Z)"
          className="flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-semibold text-zinc-800 hover:bg-zinc-100 disabled:opacity-35 disabled:pointer-events-none transition-colors"
        >
          <Redo2 className="w-3.5 h-3.5" />
          <span className="hidden md:inline">Redo</span>
        </button>

        <div className="h-4 w-[1px] bg-zinc-200 mx-1" />

        <button
          type="button"
          onClick={() => {
            fitView({ duration: 300 });
            setZoomPercent(100);
          }}
          onWheel={(e) => {
            if (e.deltaY < 0) zoomIn();
            else zoomOut();
            setZoomPercent(Math.round(getZoom() * 100));
          }}
          title="Reset zoom to fit view"
          className="px-2 py-1 rounded-lg text-xs font-mono font-semibold text-zinc-800 hover:bg-zinc-100"
        >
          {zoomPercent}%
        </button>

        <div className="h-4 w-[1px] bg-zinc-200 mx-1" />

        {searchOpen ? (
          <div className="flex items-center gap-1 px-2 py-0.5 rounded-lg bg-zinc-100 border border-zinc-400">
            <Search className="w-3.5 h-3.5 text-zinc-500" />
            <input
              ref={searchInputRef}
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Jump to node..."
              className="w-32 text-xs bg-transparent text-zinc-900 focus:outline-none"
            />
            <button
              type="button"
              onClick={() => {
                setSearchOpen(false);
                setSearchQuery('');
              }}
              className="text-zinc-500 hover:text-zinc-900"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => {
              setSearchOpen(true);
              setTimeout(() => searchInputRef.current?.focus(), 20);
            }}
            title="Search nodes (Ctrl+K)"
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold text-zinc-800 hover:bg-zinc-100 transition-colors"
          >
            <Search className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Search</span>
          </button>
        )}

        <div className="h-4 w-[1px] bg-zinc-200 mx-1" />

        <button
          type="button"
          onClick={() => runWorkflowTest()}
          disabled={isRunningTest}
          className="flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-bold text-zinc-900 bg-emerald-100 border border-zinc-900 hover:bg-emerald-200 disabled:opacity-60 transition-colors"
        >
          {isRunningTest ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-800" />
          ) : (
            <Play className="w-3.5 h-3.5 fill-zinc-900" />
          )}
          <span>{isRunningTest ? 'Running...' : 'Run Test'}</span>
        </button>

        {searchOpen && filteredNodes.length > 0 && (
          <div className="absolute top-12 left-1/2 -translate-x-1/2 w-64 rounded-xl bg-white border-[1.5px] border-zinc-900 py-1.5 z-50">
            {filteredNodes.map((node) => (
              <button
                key={node.id}
                type="button"
                onClick={() => handleSelectSearchResult(node.id)}
                className="w-full px-3 py-1.5 text-left hover:bg-zinc-100 flex items-center justify-between"
              >
                <div>
                  <p className="text-xs font-bold text-zinc-900">{node.data.title}</p>
                  {node.data.subtitle && (
                    <p className="text-[10px] text-zinc-500">{node.data.subtitle}</p>
                  )}
                </div>
                <span className="text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-zinc-100 border border-zinc-300 text-zinc-700">
                  {node.data.variant}
                </span>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 3. RIGHT CLUSTER: Share & Primary Deploy Workflow CTA */}
      <div className="pointer-events-auto flex items-center gap-2 px-2 py-1.5 rounded-xl bg-white border-[1.5px] border-zinc-900">
        <button
          type="button"
          onClick={handleShare}
          className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold text-zinc-800 hover:bg-zinc-100 transition-colors"
        >
          {copiedShare ? (
            <>
              <Check className="w-3.5 h-3.5 text-emerald-600" />
              <span>Copied</span>
            </>
          ) : (
            <>
              <Share2 className="w-3.5 h-3.5" />
              <span>Share</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={() => deployWorkflow()}
          className="flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-bold text-white bg-zinc-900 hover:bg-zinc-700 transition-colors"
        >
          <Rocket className="w-3.5 h-3.5" />
          <span>Deploy Workflow</span>
        </button>
      </div>
    </header>
  );
}
