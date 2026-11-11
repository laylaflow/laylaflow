'use client'

import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog'
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog'

export interface ExplainResult { explanation: string; warnings: string[] }
export interface DraftReview { sideEffects: string[]; configWarnings: string[] }

export function ExplainDialog({ result, onClose }: { result: ExplainResult | null; onClose: () => void }) {
  return (
    <Dialog open={!!result} onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>What this workflow does</DialogTitle>
          <DialogDescription>Plain-language explanation generated from the saved workflow.</DialogDescription>
        </DialogHeader>
        <p className="whitespace-pre-wrap text-sm text-slate-700">{result?.explanation}</p>
        {!!result?.warnings.length && (
          <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
            <p className="mb-1 font-medium">Validation warnings</p>
            <ul className="list-disc pl-4">{result.warnings.map((item, index) => <li key={index}>{item}</li>)}</ul>
          </div>
        )}
        <DialogFooter><Button variant="outline" onClick={onClose}>Close</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function GeneratePromptDialog({ open, busy, onClose, onSubmit }: {
  open: boolean; busy: boolean; onClose: () => void; onSubmit: (description: string) => void
}) {
  const [text, setText] = useState('')
  const ready = text.trim().length > 0
  return (
    <Dialog open={open} onOpenChange={next => { if (!next && !busy) onClose() }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>AI draft from a description</DialogTitle>
          <DialogDescription>Describe the business process you want to automate. The draft is shown for review and is never saved or run automatically.</DialogDescription>
        </DialogHeader>
        <Textarea
          value={text}
          onChange={event => setText(event.target.value)}
          placeholder="When a new order arrives, check payment, then email the receipt and alert the team in Slack"
          rows={5}
          autoFocus
          maxLength={4000}
        />
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button onClick={() => onSubmit(text.trim())} disabled={!ready || busy}>
            {busy && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}Generate draft
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function ReplaceDraftDialog({ review, onCancel, onConfirm }: {
  review: DraftReview | null; onCancel: () => void; onConfirm: () => void
}) {
  return (
    <AlertDialog open={!!review} onOpenChange={open => { if (!open) onCancel() }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Replace the canvas with this draft?</AlertDialogTitle>
          <AlertDialogDescription>The draft is not saved or executed automatically. You can undo it before saving.</AlertDialogDescription>
        </AlertDialogHeader>
        {!!review?.sideEffects.length && (
          <div className="text-xs text-slate-700">
            <p className="mb-1 font-medium">External actions gated by human approval</p>
            <ul className="list-disc pl-4">{review.sideEffects.map((item, index) => <li key={index}>{item}</li>)}</ul>
          </div>
        )}
        {!!review?.configWarnings.length && (
          <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
            <p className="mb-1 font-medium">Configuration required before running</p>
            <ul className="list-disc pl-4">{review.configWarnings.map((item, index) => <li key={index}>{item}</li>)}</ul>
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Keep current canvas</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>Replace canvas</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

export function RestoreVersionDialog({ version, dirty, onCancel, onConfirm }: {
  version: number | null; dirty: boolean; onCancel: () => void; onConfirm: () => void
}) {
  return (
    <AlertDialog open={version !== null} onOpenChange={open => { if (!open) onCancel() }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Load version {version} into the canvas?</AlertDialogTitle>
          <AlertDialogDescription>
            {dirty ? 'Your unsaved edits on the canvas will be replaced. ' : ''}
            The version loads as an unsaved draft. Nothing changes for running workflows until you press Save.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>Load version</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
