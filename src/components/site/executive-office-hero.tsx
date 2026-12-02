'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'

type DemoOutcome = 'waiting' | 'approved' | 'sent' | 'rejected'

const RECEIPT = [
  'Lead form received',
  'AI qualified: high intent',
  'Reply drafted and checked',
]

const DESKS = [
  { code: '01', name: 'Triage', detail: 'Intent & details', x: '8%' },
  { code: '02', name: 'Research', detail: 'Knowledge lookup', x: '29%' },
  { code: '03', name: 'Draft', detail: 'Reply prepared', x: '50%' },
  { code: '04', name: 'Dispatch', detail: 'Send & log', x: '76%' },
]

export function ExecutiveOfficeHero() {
  const [outcome, setOutcome] = useState<DemoOutcome>('waiting')
  const [receiptStep, setReceiptStep] = useState(0)
  const [autonomousStep, setAutonomousStep] = useState(0)

  useEffect(() => {
    if (outcome === 'approved') {
      const timer = window.setTimeout(() => {
        setReceiptStep(4)
        setOutcome('sent')
      }, 950)
      return () => window.clearTimeout(timer)
    }
    if (outcome === 'rejected') {
      const timer = window.setTimeout(() => setReceiptStep(3), 650)
      return () => window.clearTimeout(timer)
    }
  }, [outcome])

  useEffect(() => {
    if (outcome !== 'waiting' || autonomousStep >= DESKS.length) return
    const timer = window.setTimeout(() => {
      setAutonomousStep(current => Math.min(current + 1, DESKS.length))
      setReceiptStep(current => Math.min(current + 1, RECEIPT.length))
    }, 820)
    return () => window.clearTimeout(timer)
  }, [outcome, autonomousStep])

  const resetDemo = () => {
    setReceiptStep(0)
    setAutonomousStep(0)
    setOutcome('waiting')
  }

  const isComplete = outcome === 'sent'
  const isRejected = outcome === 'rejected'

  return (
    <section className="relative isolate overflow-hidden bg-[#08111f] px-4 pb-16 pt-16 text-white sm:pb-24 sm:pt-24">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_50%_0%,rgba(99,102,241,0.22),transparent_58%)]" />
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 opacity-[0.12] [background-image:linear-gradient(rgba(148,163,184,.22)_1px,transparent_1px),linear-gradient(90deg,rgba(148,163,184,.22)_1px,transparent_1px)] [background-size:48px_48px]" />

      <div className="relative mx-auto max-w-6xl">
        <div className="mx-auto max-w-3xl text-center">
          <p className="mb-5 inline-flex items-center gap-2 rounded-full border border-emerald-400/20 bg-emerald-400/[0.07] px-4 py-1.5 text-xs font-semibold tracking-wide text-emerald-300 sm:text-sm">
            <span className="size-1.5 rounded-full bg-emerald-400 shadow-[0_0_12px_rgba(52,211,153,.9)]" />
            YOUR AI TEAM. YOUR FINAL SAY.
          </p>
          <h1 className="text-4xl font-bold tracking-tight text-white sm:text-5xl md:text-6xl lg:text-7xl">
            AI that asks before it acts.
          </h1>
          <p className="mx-auto mt-5 max-w-2xl text-base leading-7 text-slate-300 sm:text-lg sm:leading-8">
            Your AI employees handle the work, prepare the decisions, and bring them to your desk. You stay in control of what happens next.
          </p>
          <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
            <Link href="/app" className="rounded-xl bg-emerald-400 px-7 py-3.5 font-semibold text-slate-950 shadow-lg shadow-emerald-500/20 transition hover:bg-emerald-300">
              Start free <span aria-hidden="true">→</span>
            </Link>
            <Link href="/templates" className="rounded-xl border border-white/15 bg-white/[0.04] px-7 py-3.5 font-medium text-slate-200 transition hover:bg-white/[0.09]">
              Explore workflows
            </Link>
          </div>
        </div>

        <div className="relative mx-auto mt-12 max-w-5xl overflow-hidden rounded-[28px] border border-slate-700/80 bg-[#0d1929] p-3 shadow-[0_32px_100px_rgba(0,0,0,.45)] sm:mt-16 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-700/70 px-2 pb-4">
            <div className="flex items-center gap-3">
              <span className="flex size-9 items-center justify-center rounded-xl border border-indigo-400/20 bg-indigo-400/10 text-indigo-300">
                <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                  <path d="M3 21V5l9-3 9 3v16M3 8h18M8 8v13m8-13v13M3 14h18" />
                </svg>
              </span>
              <div>
                <p className="text-sm font-semibold text-white">LaylaFlow headquarters</p>
                <p className="text-[11px] text-slate-400">LIVE OFFICE SIMULATION · LEAD ENQUIRY 0248</p>
              </div>
            </div>
            <span className="inline-flex items-center gap-2 rounded-full border border-emerald-400/20 bg-emerald-400/[0.07] px-3 py-1 text-[11px] font-medium text-emerald-300">
              <span className="size-1.5 animate-pulse rounded-full bg-emerald-400" />
              {outcome === 'waiting' ? autonomousStep < DESKS.length ? 'Agents working' : 'Approval required' : isComplete ? 'Run completed' : isRejected ? 'Returned with note' : 'Decision recorded'}
            </span>
          </div>

          <div className="relative mt-3 overflow-hidden rounded-2xl border border-slate-700/70 bg-[#101f31] p-3 sm:p-5">
            <div className="pointer-events-none absolute inset-0 opacity-[0.16] [background-image:linear-gradient(rgba(148,163,184,.18)_1px,transparent_1px),linear-gradient(90deg,rgba(148,163,184,.18)_1px,transparent_1px)] [background-size:24px_24px]" />
            <div className="relative">
              <div className="mb-3 flex items-center justify-between px-1">
                <span className="text-[10px] font-semibold uppercase tracking-[0.2em] text-slate-500">Operations floor · Level 01</span>
                <span className="text-[10px] text-slate-500">4 departments · executive authority</span>
              </div>

              <div className="relative min-h-[390px] overflow-hidden rounded-xl border border-slate-600/70 bg-[#0b1726] sm:min-h-[340px]">
                <svg viewBox="0 0 1000 340" preserveAspectRatio="none" className="absolute inset-0 h-full w-full" aria-hidden="true">
                  <defs>
                    <pattern id="lf-floor-grid" width="28" height="28" patternUnits="userSpaceOnUse">
                      <path d="M28 0H0V28" fill="none" stroke="#334155" strokeWidth="1" opacity=".55" />
                    </pattern>
                  </defs>
                  <rect width="1000" height="340" fill="url(#lf-floor-grid)" />
                  <rect x="18" y="18" width="964" height="304" rx="5" fill="none" stroke="#64748b" strokeWidth="3" />
                  <rect x="30" y="126" width="940" height="88" fill="#17283a" stroke="#475569" strokeWidth="1.5" />
                  <path d="M30 136H970M30 204H970" stroke="#64748b" strokeDasharray="5 7" opacity=".7" />
                  <text x="500" y="177" fill="#64748b" textAnchor="middle" fontSize="14" letterSpacing="5">CENTRAL OPERATIONS HALLWAY</text>
                  <path d="M18 270H0V315H60" fill="none" stroke="#64748b" strokeWidth="4" />
                  <path d="M18 270A45 45 0 0 0 63 315" fill="none" stroke="#475569" strokeWidth="1.5" />
                  <path d="M982 270H1000V315H940" fill="none" stroke="#64748b" strokeWidth="4" />
                  <path d="M982 270A45 45 0 0 1 937 315" fill="none" stroke="#475569" strokeWidth="1.5" />
                  <path d="M125 126V70H875V126" fill="none" stroke="#475569" strokeWidth="2" />
                  <path d="M125 214V270H875V214" fill="none" stroke="#475569" strokeWidth="2" />
                  <path d="M125 70V126M335 70V126M545 70V126M755 70V126" stroke="#64748b" strokeWidth="2" />
                  <path d="M125 214V270M335 214V270M545 214V270M755 214V270" stroke="#64748b" strokeWidth="2" />
                  <path d="M125 170H875" stroke="#8b5cf6" strokeWidth="2" strokeDasharray="7 8" opacity=".5" />
                  <circle cx="875" cy="170" r="7" fill="#f59e0b" opacity=".9" />
                </svg>

                <div className="absolute inset-x-3 top-3 grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
                  {DESKS.map((desk, index) => {
                    const active = (outcome === 'waiting' && index === autonomousStep && autonomousStep < DESKS.length) || (outcome === 'approved' && index === 3)
                    const done = outcome === 'sent' || (outcome === 'waiting' && index < autonomousStep) || (outcome === 'approved' && index < 3) || (isRejected && index < 3)
                    return (
                      <div key={desk.code} className={`relative rounded-lg border p-2.5 backdrop-blur-sm transition-all duration-500 sm:p-3 ${active ? 'border-emerald-300/70 bg-emerald-400/[0.12] shadow-[0_0_28px_rgba(16,185,129,.16)] ring-1 ring-emerald-300/20' : done ? 'border-emerald-400/30 bg-emerald-400/[0.05]' : 'border-slate-600/70 bg-slate-900/80'}`}>
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-[9px] font-bold tracking-wider text-slate-500">DESK-{desk.code}</span>
                          <span className={`relative size-1.5 rounded-full ${active ? 'bg-emerald-300 shadow-[0_0_10px_rgba(52,211,153,1)] motion-safe:animate-pulse' : done ? 'bg-emerald-400' : 'bg-slate-600'}`} />
                        </div>
                        <p className="mt-1 text-xs font-semibold text-slate-100">{desk.name}</p>
                        <p className="mt-0.5 hidden text-[10px] text-slate-400 sm:block">{desk.detail}</p>
                        <p className={`mt-2 text-[9px] font-medium ${done ? 'text-emerald-300' : active ? 'text-emerald-200' : 'text-slate-500'}`}>{done ? 'Complete' : active ? outcome === 'approved' ? 'Dispatching' : 'Agent working' : outcome === 'waiting' && autonomousStep === DESKS.length ? 'Stand by' : 'Queued'}</p>
                      </div>
                    )
                  })}
                </div>

                <div
                  style={{ left: ['12%', '33%', '54%', '78%', '54%'][autonomousStep], top: autonomousStep === DESKS.length ? '80%' : '47%' }}
                  className="absolute z-10 flex -translate-x-1/2 -translate-y-1/2 items-center gap-2 rounded-full border border-violet-300/40 bg-violet-500/15 px-3 py-1.5 text-[10px] font-semibold text-violet-200 shadow-[0_0_20px_rgba(139,92,246,.2)] transition-[left,top] duration-1000 ease-in-out"
                >
                  <span className="relative size-2 rounded-sm bg-violet-300 shadow-[0_0_12px_rgba(196,181,253,.9)]" />
                  {outcome === 'waiting' && autonomousStep < DESKS.length ? `AGENT PACKET · ${DESKS[autonomousStep].name.toUpperCase()}` : outcome === 'waiting' ? 'AWAITING EXECUTIVE APPROVAL' : outcome === 'sent' ? 'DISPATCH COMPLETE' : outcome === 'rejected' ? 'RETURNED TO DRAFT' : 'DISPATCHING'}
                </div>

                <div className="absolute bottom-3 left-3 right-3 grid grid-cols-2 gap-2 sm:grid-cols-[1fr_1.2fr_1fr]">
                  <div className="rounded-lg border border-slate-600/70 bg-slate-900/90 p-2.5">
                    <p className="text-[9px] font-bold uppercase tracking-wider text-slate-500">Intake</p>
                    <p className="mt-1 text-xs font-semibold text-slate-200">New enquiry</p>
                    <p className="text-[10px] text-slate-400">Website contact form</p>
                  </div>
                  <div className={`col-span-2 rounded-lg border p-2.5 transition-colors duration-500 sm:col-span-1 ${outcome === 'waiting' ? 'border-amber-400/70 bg-amber-400/[0.09] shadow-[0_0_26px_rgba(245,158,11,.12)]' : isRejected ? 'border-rose-400/60 bg-rose-400/[0.08]' : 'border-emerald-400/50 bg-emerald-400/[0.08]'}`}>
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-[9px] font-bold uppercase tracking-wider text-slate-400">Executive desk · 05</p>
                      <span className={`size-2 rounded-full ${outcome === 'waiting' ? 'animate-pulse bg-amber-400' : isRejected ? 'bg-rose-400' : 'bg-emerald-400'}`} />
                    </div>
                    <p className="mt-1 text-xs font-semibold text-white">{outcome === 'waiting' ? 'Approval required' : isRejected ? 'Returned to Draft' : 'Decision recorded'}</p>
                    <p className="text-[10px] text-slate-400">{outcome === 'waiting' ? 'Waiting for your decision' : isRejected ? 'Revision note attached' : 'Human sign-off complete'}</p>
                  </div>
                  <div className="hidden rounded-lg border border-slate-600/70 bg-slate-900/90 p-2.5 sm:block">
                    <p className="text-[9px] font-bold uppercase tracking-wider text-slate-500">Exit</p>
                    <p className="mt-1 text-xs font-semibold text-slate-200">Dispatch</p>
                    <p className="text-[10px] text-slate-400">Reply + lead log</p>
                  </div>
                </div>

                <div aria-hidden="true" style={{ left: ['12%', '33%', '54%', '78%', '54%'][autonomousStep], top: autonomousStep === DESKS.length ? '80%' : '47%' }} className={`pointer-events-none absolute z-20 size-3 -translate-x-1/2 -translate-y-1/2 rounded-sm border-2 border-white bg-violet-400 shadow-[0_0_18px_rgba(167,139,250,.95)] transition-[left,top,transform] duration-1000 ease-in-out ${outcome === 'sent' ? 'rotate-90' : isRejected ? 'rotate-45' : ''}`} />
              </div>

              <div className="mt-3 grid gap-3 sm:grid-cols-[1fr_1.1fr]">
                <div className="rounded-xl border border-slate-700/80 bg-[#0a1523] p-4">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-slate-500">Run receipt</p>
                    <span className="text-[10px] text-slate-500">DEMO · NO LIVE DATA</span>
                  </div>
                  <ol className="mt-3 space-y-2">
                    {RECEIPT.map((entry, index) => (
                      <li key={entry} className="flex items-start gap-2 text-xs">
                        <span className={`mt-1 size-1.5 shrink-0 rounded-full ${index < receiptStep ? 'bg-emerald-400' : 'bg-slate-600'}`} />
                        <span className={index < receiptStep ? 'text-slate-200' : 'text-slate-500'}>{entry}</span>
                      </li>
                    ))}
                    {isComplete && <li className="flex items-start gap-2 text-xs text-emerald-300"><span className="mt-1 size-1.5 rounded-full bg-emerald-400" />Reply sent · lead logged to sheet</li>}
                    {isRejected && <li className="flex items-start gap-2 text-xs text-rose-300"><span className="mt-1 size-1.5 rounded-full bg-rose-400" />Rejected · revise tone and shorten the reply</li>}
                  </ol>
                </div>

                <div className="flex flex-col justify-center rounded-xl border border-slate-700/80 bg-[#0a1523] p-4">
                  <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-amber-300">Your decision</p>
                  <p className="mt-2 text-sm font-semibold leading-6 text-white">The agent drafted a reply to this customer. Send it?</p>
                  <p className="mt-1 text-xs leading-5 text-slate-400">“Thanks for your enquiry. Based on your requirements, I’d be happy to arrange a short call…”</p>
                  {outcome === 'waiting' && autonomousStep < DESKS.length ? (
                    <div className="mt-4 rounded-xl border border-emerald-400/15 bg-emerald-400/[0.04] p-3" role="status" aria-live="polite">
                      <div className="flex items-center justify-between gap-3 text-xs">
                        <span className="font-semibold text-emerald-200">{DESKS[autonomousStep].name} agent is working</span>
                        <span className="tabular-nums text-slate-400">{autonomousStep + 1} / {DESKS.length}</span>
                      </div>
                      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-slate-700/80">
                        <div className="h-full rounded-full bg-gradient-to-r from-emerald-400 to-cyan-300 transition-[width] duration-700" style={{ width: `${((autonomousStep + 1) / DESKS.length) * 100}%` }} />
                      </div>
                      <p className="mt-2 text-[11px] leading-5 text-slate-400">Agents are routing the lead, checking context and preparing the reply. External actions remain locked until you approve.</p>
                    </div>
                  ) : outcome === 'waiting' ? (
                    <div className="mt-4 flex flex-wrap gap-2">
                      <button type="button" onClick={() => setOutcome('approved')} className="inline-flex min-h-10 flex-1 items-center justify-center gap-2 rounded-lg bg-emerald-400 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-emerald-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0a1523]">
                        <span aria-hidden="true">✓</span> Approve
                      </button>
                      <button type="button" onClick={() => setOutcome('rejected')} className="inline-flex min-h-10 flex-1 items-center justify-center gap-2 rounded-lg border border-rose-400/40 bg-rose-400/[0.08] px-4 py-2 text-sm font-semibold text-rose-200 transition hover:bg-rose-400/[0.16] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0a1523]">
                        <span aria-hidden="true">↶</span> Reject
                      </button>
                    </div>
                  ) : (
                    <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                      <p role="status" aria-live="polite" className={`text-xs font-semibold ${isRejected ? 'text-rose-300' : 'text-emerald-300'}`}>
                        {isRejected ? 'Returned with your revision note.' : isComplete ? 'Reply sent. Lead logged.' : 'Approval recorded. Dispatching…'}
                      </p>
                      <button type="button" onClick={resetDemo} className="rounded-lg border border-slate-600 px-3 py-2 text-xs font-semibold text-slate-200 transition hover:bg-white/5">Replay demo</button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
          <p className="mt-3 text-center text-[10px] text-slate-500">A guided product simulation. Your choice changes this demo only; no message is sent and no customer data is changed.</p>
        </div>
      </div>
    </section>
  )
}
