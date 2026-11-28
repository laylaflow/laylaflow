'use client'

import type { ReactNode } from 'react'

export function AreaHeading({ eyebrow, title, description, action }: {
  eyebrow: string
  title: string
  description: string
  action?: ReactNode
}) {
  return (
    <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
      <div>
        <p className="text-[9px] font-semibold uppercase tracking-[.18em] text-cyan-300">{eyebrow}</p>
        <h2 className="mt-1 text-lg font-semibold text-white">{title}</h2>
        <p className="mt-1 max-w-3xl text-xs leading-5 text-slate-400">{description}</p>
      </div>
      {action}
    </div>
  )
}

export function EmptyState({ title, description }: { title: string; description: string }) {
  return (
    <div className="rounded-xl border border-dashed border-white/10 bg-black/10 px-5 py-8 text-center">
      <p className="text-xs font-semibold text-slate-300">{title}</p>
      <p className="mx-auto mt-1 max-w-lg text-[10px] leading-4 text-slate-500">{description}</p>
    </div>
  )
}
