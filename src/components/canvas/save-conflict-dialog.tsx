'use client'

/**
 * Shown when a save is refused because someone else saved this workflow after it was opened here. Nothing is
 * overwritten until the person chooses: take the latest version (this editor's unsaved changes are dropped)
 * or save over it (the other person's changes are replaced, though both stay in the version history).
 */

import { useState } from 'react'
import {
  AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { useAppStore } from '@/lib/store'

export function SaveConflictDialog() {
  const conflict = useAppStore(s => s.saveConflict)
  const resolve = useAppStore(s => s.resolveSaveConflict)
  const [busy, setBusy] = useState(false)

  const choose = async (choice: 'reload' | 'overwrite') => {
    setBusy(true)
    try { await resolve(choice) } finally { setBusy(false) }
  }

  return (
    <AlertDialog open={conflict !== null}>
      <AlertDialogContent data-testid="save-conflict-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>Someone else saved changes to this workflow</AlertDialogTitle>
          <AlertDialogDescription>
            Your changes were not saved, so nothing of theirs was lost. Load their latest version and redo your edits, or save yours over it.
            Both versions stay in the version history, so either choice can be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => void choose('reload')}>Load their version</Button>
          <Button disabled={busy} onClick={() => void choose('overwrite')}>Save mine over it</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
