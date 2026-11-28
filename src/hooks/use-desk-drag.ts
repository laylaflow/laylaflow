'use client'

// Desk drag-and-drop state machine for the Virtual Office floor:
// pointer capture drag, drop-target resolution and keyboard moves.
// Pure interaction logic — persistence happens through the provided
// moveDesk callback, which stays in the page.

import { useState } from 'react'
import type { KeyboardEvent, PointerEvent } from 'react'
import { cellAfterKey, isDeskMoveKey, type OfficeCell } from '@/lib/virtual-office'

/** A desk being dragged with a mouse, finger or pen. */
export type DragState = { deskId: string; pointerId: number; startX: number; startY: number; dx: number; dy: number; target: OfficeCell }

export function useDeskDrag<TDesk extends DeskLike>({
  cellAtPoint,
  moveDesk,
  canEdit,
  saving,
  rows,
}: {
  /** The grid cell under a screen point, from the browser's real layout. */
  cellAtPoint: (clientX: number, clientY: number) => OfficeCell | null
  /** Persists a desk move after collision checks. */
  moveDesk: (desk: TDesk, target: OfficeCell) => void
  canEdit: (desk: TDesk) => boolean
  /** Desk id currently being persisted, or null. */
  saving: string | null
  /** Grid row count for keyboard-move clamping. */
  rows: number
}) {
  const [drag, setDrag] = useState<DragState | null>(null)

  const beginDrag = (event: PointerEvent<HTMLButtonElement>, desk: TDesk) => {
    if (event.button !== 0 || saving || !canEdit(desk)) return
    event.currentTarget.setPointerCapture(event.pointerId)
    setDrag({
      deskId: desk.id, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, dx: 0, dy: 0,
      target: { x: desk.positionX, y: desk.positionY },
    })
  }

  const continueDrag = (event: PointerEvent<HTMLButtonElement>) => {
    if (!drag || event.pointerId !== drag.pointerId) return
    const target = cellAtPoint(event.clientX, event.clientY) ?? drag.target
    setDrag({ ...drag, dx: event.clientX - drag.startX, dy: event.clientY - drag.startY, target })
  }

  const finishDrag = (event: PointerEvent<HTMLButtonElement>, desk: TDesk) => {
    if (!drag || event.pointerId !== drag.pointerId) return
    const target = cellAtPoint(event.clientX, event.clientY) ?? drag.target
    setDrag(null)
    moveDesk(desk, target)
  }

  const handleKeys = (event: KeyboardEvent<HTMLButtonElement>, desk: TDesk) => {
    if (event.key === 'Escape' && drag) { setDrag(null); return }
    if (!isDeskMoveKey(event.key) || saving || !canEdit(desk)) return
    event.preventDefault()
    moveDesk(desk, cellAfterKey({ x: desk.positionX, y: desk.positionY }, event.key, rows - 1))
  }

  return { drag, setDrag, beginDrag, continueDrag, finishDrag, handleKeys }
}

type DeskLike = { id: string; positionX: number; positionY: number }
