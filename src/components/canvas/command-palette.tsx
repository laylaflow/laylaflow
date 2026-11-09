'use client'

/**
 * Canvas ⌘K command palette.
 *
 * Differentiator vs n8n / Make / Zapier: a single fuzzy keyboard-driven surface
 * that knows about the live workflow — add any node, jump to any node, run/save
 * the workflow, toggle panels — without leaving the keyboard. n8n has a node
 * search box only; Make has nothing comparable on the canvas; Zapier hides
 * every action behind a sidebar.
 *
 * The palette is a presentation component: callers build the command list and
 * pass it in. This keeps the canvas-editor's local undo/redo/layout closures
 * in scope while letting the palette stay stateless and testable.
 */

import { useMemo } from 'react'
import {
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandSeparator,
  CommandShortcut,
} from '@/components/ui/command'

export interface PaletteCommand {
  /** Stable unique id. */
  id: string
  /** Main label shown to the user. */
  label: string
  /** Optional secondary line (e.g. node description or node id). */
  hint?: string
  /** Optional right-aligned keyboard shortcut hint. */
  shortcut?: string
  /** Group heading; commands with the same heading cluster together. */
  group: string
  /** Extra keywords used only for fuzzy matching, not displayed. */
  keywords?: string
  /** Run when the user picks this command. Palette closes itself afterwards. */
  perform: () => void | Promise<void>
}

export interface CommandPaletteProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  commands: PaletteCommand[]
  /** Title for accessibility / screen readers. */
  title?: string
}

export function CommandPalette({
  open,
  onOpenChange,
  commands,
  title = 'Command Palette',
}: CommandPaletteProps) {
  // Group commands preserving first-seen order so the caller controls layout.
  const grouped = useMemo(() => {
    const order: string[] = []
    const map = new Map<string, PaletteCommand[]>()
    for (const cmd of commands) {
      if (!map.has(cmd.group)) {
        map.set(cmd.group, [])
        order.push(cmd.group)
      }
      map.get(cmd.group)!.push(cmd)
    }
    return order.map(group => ({ group, items: map.get(group)! }))
  }, [commands])

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description="Search nodes and actions, then press Enter to run."
    >
      <CommandInput placeholder="Type a command or search…" />
      <CommandList>
        <CommandEmpty>No results found.</CommandEmpty>
        {grouped.map(({ group, items }, idx) => (
          <div key={group}>
            <CommandGroup heading={group}>
              {items.map(cmd => (
                <CommandItem
                  key={cmd.id}
                  value={`${cmd.label} ${cmd.hint ?? ''} ${cmd.keywords ?? ''}`}
                  onSelect={() => {
                    // Close first so side-effects (toasts, focus shifts) land on
                    // the canvas rather than on a closing dialog.
                    onOpenChange(false)
                    void cmd.perform()
                  }}
                >
                  <div className="flex flex-col">
                    <span>{cmd.label}</span>
                    {cmd.hint && (
                      <span className="text-[10px] text-slate-400 truncate">{cmd.hint}</span>
                    )}
                  </div>
                  {cmd.shortcut && <CommandShortcut>{cmd.shortcut}</CommandShortcut>}
                </CommandItem>
              ))}
            </CommandGroup>
            {idx < grouped.length - 1 && <CommandSeparator />}
          </div>
        ))}
      </CommandList>
    </CommandDialog>
  )
}
