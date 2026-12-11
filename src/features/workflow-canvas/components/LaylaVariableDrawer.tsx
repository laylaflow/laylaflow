'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Variable,
  Plus,
  Trash2,
  Copy,
  Check,
  X,
  Lock,
  Eye,
  EyeOff,
} from 'lucide-react';
import { useVariableStore } from '../store/useVariableStore';
import type { VariableType } from '../types/variable';
import { LaylaDataStoreDrawer } from './LaylaDataStoreDrawer';

export function LaylaVariableDrawer() {
  const variables = useVariableStore((state) => state.variables);
  const addVariable = useVariableStore((state) => state.addVariable);
  const deleteVariable = useVariableStore((state) => state.deleteVariable);

  const [isOpen, setIsOpen] = useState(false);
  const [keyInput, setKeyInput] = useState('');
  const [valueInput, setValueInput] = useState('');
  const [typeInput, setTypeInput] = useState<VariableType>('string');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});
  const [formError, setFormError] = useState('');
  const [copyError, setCopyError] = useState('');
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (copyTimer.current) clearTimeout(copyTimer.current);
  }, []);

  const handleCreate = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError('');

    if (!keyInput.trim()) {
      setFormError('Enter a variable name.');
      return;
    }

    const added = addVariable({
      key: keyInput,
      value: valueInput,
      type: typeInput,
    });

    if (!added) {
      setFormError('Use a valid, unique variable name (letters, numbers and underscores).');
      return;
    }

    setKeyInput('');
    setValueInput('');
    setTypeInput('string');
  };

  const handleCopyToken = async (id: string, key: string, isSecret: boolean) => {
    const token = isSecret ? `{{secrets.${key}}}` : `{{vars.${key}}}`;
    setCopyError('');

    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard access is unavailable.');
      await navigator.clipboard.writeText(token);
      setCopiedId(id);
      if (copyTimer.current) clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopiedId(null), 1500);
    } catch {
      setCopyError('Could not copy the token. Check browser clipboard permissions.');
    }
  };

  const toggleReveal = (id: string) => {
    setRevealedIds((previous) => ({ ...previous, [id]: !previous[id] }));
  };

  if (!isOpen) {
    return (
      <>
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        aria-label={`Open workflow variables, ${variables.length} defined`}
        className="fixed left-4 bottom-20 z-40 flex items-center gap-1.5 rounded-xl border-[1.5px] border-zinc-900 bg-white px-3 py-2 text-xs font-bold text-zinc-900 transition-colors hover:bg-zinc-900 hover:text-white"
      >
        <Variable className="h-3.5 w-3.5" />
        <span>Variables ({variables.length})</span>
      </button>
      <LaylaDataStoreDrawer />
      </>
    );
  }

  return (
    <>
    <aside
      aria-label="Workflow variables"
      className="fixed bottom-6 left-4 top-20 z-40 flex w-80 max-w-[calc(100vw-2rem)] flex-col overflow-hidden rounded-xl border-[1.5px] border-zinc-900 bg-white font-sans shadow-xl"
    >
      <div className="flex items-center justify-between border-b border-zinc-900 bg-zinc-50 px-3.5 py-2.5">
        <div className="flex items-center gap-1.5">
          <Variable className="h-4 w-4 text-zinc-900" />
          <h2 className="text-xs font-extrabold text-zinc-900">Workflow Variables</h2>
        </div>
        <button
          type="button"
          onClick={() => setIsOpen(false)}
          aria-label="Close variables"
          className="rounded-md p-1 text-zinc-600 hover:bg-zinc-200 hover:text-zinc-900"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <form onSubmit={handleCreate} className="space-y-2 border-b border-zinc-900 bg-zinc-50/60 p-3">
        <div className="flex gap-1.5">
          <label className="sr-only" htmlFor="layla-variable-key">Variable name</label>
          <input
            id="layla-variable-key"
            type="text"
            value={keyInput}
            onChange={(event) => setKeyInput(event.target.value)}
            placeholder="variableName"
            autoComplete="off"
            maxLength={80}
            className="min-w-0 flex-1 rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 font-mono text-xs text-zinc-900 outline-none focus:border-zinc-900"
          />
          <label className="sr-only" htmlFor="layla-variable-type">Variable type</label>
          <select
            id="layla-variable-type"
            value={typeInput}
            onChange={(event) => setTypeInput(event.target.value as VariableType)}
            className="rounded-lg border border-zinc-300 bg-white px-2 py-1.5 font-mono text-xs text-zinc-900 outline-none focus:border-zinc-900"
          >
            <option value="string">string</option>
            <option value="number">number</option>
            <option value="boolean">boolean</option>
            <option value="json">json</option>
            <option value="secret">secret</option>
          </select>
        </div>

        <div className="flex gap-1.5">
          <label className="sr-only" htmlFor="layla-variable-value">Variable value</label>
          <input
            id="layla-variable-value"
            type={typeInput === 'secret' ? 'password' : 'text'}
            value={valueInput}
            onChange={(event) => setValueInput(event.target.value)}
            placeholder="Enter value..."
            autoComplete="off"
            maxLength={10000}
            className="min-w-0 flex-1 rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 font-mono text-xs text-zinc-900 outline-none focus:border-zinc-900"
          />
          <button
            type="submit"
            className="flex shrink-0 items-center gap-1 rounded-lg bg-zinc-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-zinc-800"
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add</span>
          </button>
        </div>
        {formError && <p role="alert" className="text-[11px] text-rose-600">{formError}</p>}
      </form>

      <div className="flex-1 space-y-2 overflow-y-auto p-3">
        {variables.length === 0 ? (
          <p className="py-8 text-center text-xs text-zinc-500">No variables defined yet.</p>
        ) : (
          variables.map((item) => {
            const isRevealed = Boolean(revealedIds[item.id]);
            const token = item.isSecret ? `{{secrets.${item.key}}}` : `{{vars.${item.key}}}`;

            return (
              <div
                key={item.id}
                className="space-y-1.5 rounded-lg border border-zinc-300 bg-white p-2.5 transition-colors hover:border-zinc-900"
              >
                <div className="flex items-center justify-between gap-1">
                  <div className="flex min-w-0 items-center gap-1.5">
                    {item.isSecret && <Lock className="h-3 w-3 shrink-0 text-amber-600" />}
                    <span className="truncate font-mono text-xs font-bold text-zinc-900">{item.key}</span>
                    <span className="rounded border border-zinc-300 bg-zinc-100 px-1.5 py-0.5 font-mono text-[9px] uppercase text-zinc-600">
                      {item.type}
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-0.5">
                    {item.isSecret && (
                      <button
                        type="button"
                        onClick={() => toggleReveal(item.id)}
                        aria-label={isRevealed ? `Hide ${item.key}` : `Reveal ${item.key}`}
                        title={isRevealed ? 'Hide secret' : 'Reveal secret'}
                        className="rounded p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900"
                      >
                        {isRevealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => void handleCopyToken(item.id, item.key, item.isSecret)}
                      aria-label={`Copy reference for ${item.key}`}
                      title={`Copy ${token}`}
                      className="rounded p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900"
                    >
                      {copiedId === item.id
                        ? <Check className="h-3.5 w-3.5 text-emerald-600" />
                        : <Copy className="h-3.5 w-3.5" />}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        deleteVariable(item.id);
                        setRevealedIds((previous) => {
                          const next = { ...previous };
                          delete next[item.id];
                          return next;
                        });
                      }}
                      aria-label={`Delete ${item.key}`}
                      title="Delete variable"
                      className="rounded p-1 text-zinc-500 hover:bg-zinc-100 hover:text-rose-600"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <div className="truncate rounded border border-zinc-200 bg-zinc-50 px-2 py-1 font-mono text-[11px] text-zinc-700">
                  {item.isSecret && !isRevealed ? '••••••••••••••••' : item.value || '""'}
                </div>
                {item.description && <p className="truncate text-[10px] text-zinc-500">{item.description}</p>}
              </div>
            );
          })
        )}
      </div>

      <div className="border-t border-zinc-200 bg-zinc-50 px-3 py-2">
        <p className="text-[10px] leading-relaxed text-zinc-500">
          Secret values are masked in this panel only. Use LaylaFlow Credentials for production secret storage.
        </p>
        {copyError && <p role="status" className="mt-1 text-[10px] text-rose-600">{copyError}</p>}
      </div>
    </aside>
    <LaylaDataStoreDrawer />
    </>
  );
}
