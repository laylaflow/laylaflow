import Link from 'next/link'

const LANES = [
  {
    label: 'Intake & context',
    tone: 'sky',
    steps: ['Lead form', 'Normalize brief', 'Read playbook', 'Check past leads', 'HTTP lookup'],
  },
  {
    label: 'AI qualification',
    tone: 'violet',
    steps: ['Qualify intent', 'Route by intent'],
  },
  {
    label: 'High-intent lane',
    tone: 'amber',
    steps: ['Verify details', 'Human approval', 'WhatsApp reply', 'Team update', 'Email copy', 'Lead record'],
  },
  {
    label: 'General enquiry lane',
    tone: 'emerald',
    steps: ['Human approval', 'Team update', 'Email copy', 'Lead record'],
  },
]

const EVENTS = [
  { time: '09:41:02', title: 'Lead received', detail: 'Website form · Ana Lopez', state: 'done' },
  { time: '09:41:03', title: 'Qualification complete', detail: 'High intent · 30-day timeline', state: 'done' },
  { time: '09:41:04', title: 'Approval requested', detail: 'WhatsApp reply · waiting for a person', state: 'waiting' },
  { time: '—', title: 'External action', detail: 'Not sent until approval is granted', state: 'locked' },
]

const toneClasses: Record<string, string> = {
  sky: 'border-sky-300/30 bg-sky-400/10 text-sky-100',
  violet: 'border-violet-300/30 bg-violet-400/10 text-violet-100',
  amber: 'border-amber-300/30 bg-amber-400/10 text-amber-100',
  emerald: 'border-emerald-300/30 bg-emerald-400/10 text-emerald-100',
}

export function WorkflowProofSection() {
  return (
    <section className="relative overflow-hidden border-y border-slate-200 bg-[#f6f8fc] py-20 sm:py-28 dark:border-slate-800 dark:bg-[#0b1220]">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 opacity-50 [background-image:radial-gradient(#94a3b8_0.7px,transparent_0.7px)] [background-size:18px_18px] dark:opacity-15" />
      <div className="relative mx-auto max-w-6xl px-4">
        <div className="mx-auto max-w-3xl text-center">
          <p className="text-xs font-bold uppercase tracking-[0.22em] text-violet-700 dark:text-violet-300">A real workflow, not a mock feature list</p>
          <h2 className="mt-4 text-3xl font-bold tracking-tight text-slate-950 sm:text-4xl dark:text-white">See the work. See the decision. See what happened.</h2>
          <p className="mt-4 text-base leading-7 text-slate-600 sm:text-lg dark:text-slate-300">A lead moves through qualification, branches by intent, and pauses at a human approval step before customer-facing actions. The run keeps a readable trail from trigger to outcome.</p>
        </div>

        <div className="mt-12 grid gap-5 lg:grid-cols-[1.2fr_0.8fr]">
          <div className="overflow-hidden rounded-[26px] border border-slate-800 bg-[#0b1424] p-4 shadow-[0_24px_70px_rgba(15,23,42,.18)] sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-4">
              <div>
                <p className="text-sm font-semibold text-white">Lead capture & AI qualification</p>
                <p className="mt-1 text-[11px] text-slate-400">STARTER TEMPLATE · SALES AUTOMATION</p>
              </div>
              <span className="rounded-full border border-emerald-400/25 bg-emerald-400/10 px-3 py-1 text-[10px] font-semibold text-emerald-300">Human approval built in</span>
            </div>

            <div className="mt-5 space-y-3">
              {LANES.map((lane, index) => (
                <div key={lane.label} className="rounded-2xl border border-white/10 bg-white/[0.025] p-3 sm:p-4">
                  <div className="mb-3 flex items-center justify-between gap-3">
                    <span className="text-[10px] font-bold uppercase tracking-[0.16em] text-slate-400">{lane.label}</span>
                    <span className="text-[10px] text-slate-500">LANE 0{index + 1}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {lane.steps.map((step, stepIndex) => (
                      <div key={step} className="flex items-center gap-2">
                        <span className={`inline-flex min-h-9 items-center rounded-lg border px-3 py-2 text-[11px] font-medium ${toneClasses[lane.tone]}`}>
                          {step}
                        </span>
                        {stepIndex < lane.steps.length - 1 && <span aria-hidden="true" className="text-slate-500">→</span>}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.035] px-4 py-3">
              <span className="text-xs text-slate-300">The rejection path loops back for revision. A failed lookup routes to an ops alert.</span>
              <span className="text-[10px] font-semibold text-slate-500">27 STEPS · 32 CONNECTIONS</span>
            </div>
          </div>

          <div className="flex flex-col rounded-[26px] border border-slate-200 bg-white p-5 shadow-[0_24px_70px_rgba(15,23,42,.08)] sm:p-6 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-sm font-semibold text-slate-950 dark:text-white">Run decision log</p>
                <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">ILLUSTRATIVE RUN RECEIPT</p>
              </div>
              <span className="rounded-full bg-amber-50 px-2.5 py-1 text-[10px] font-semibold text-amber-700 dark:bg-amber-400/10 dark:text-amber-300">Awaiting approval</span>
            </div>

            <ol className="mt-6 flex-1 space-y-0">
              {EVENTS.map((event, index) => (
                <li key={event.title} className="relative flex gap-3 pb-6 last:pb-0">
                  {index < EVENTS.length - 1 && <span aria-hidden="true" className="absolute left-[7px] top-4 h-full w-px bg-slate-200 dark:bg-slate-700" />}
                  <span className={`relative mt-1 size-[15px] shrink-0 rounded-full border-[3px] ${event.state === 'done' ? 'border-emerald-500 bg-white dark:bg-slate-900' : event.state === 'waiting' ? 'border-amber-500 bg-amber-100 dark:bg-amber-400/20' : 'border-slate-300 bg-slate-100 dark:border-slate-600 dark:bg-slate-800'}`} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                      <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">{event.title}</p>
                      <span className="font-mono text-[10px] tabular-nums text-slate-400">{event.time}</span>
                    </div>
                    <p className="mt-1 text-xs leading-5 text-slate-500 dark:text-slate-400">{event.detail}</p>
                  </div>
                </li>
              ))}
            </ol>

            <div className="mt-5 rounded-xl border border-amber-200 bg-amber-50/80 p-4 dark:border-amber-400/20 dark:bg-amber-400/[0.06]">
              <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-amber-700 dark:text-amber-300">The control point</p>
              <p className="mt-2 text-sm font-semibold text-slate-900 dark:text-white">No approval. No send.</p>
              <p className="mt-1 text-xs leading-5 text-slate-600 dark:text-slate-300">The run can prepare the work, but the external action stays locked until a person decides.</p>
            </div>
          </div>
        </div>

        <div className="mt-8 flex flex-col items-center justify-center gap-3 text-center sm:flex-row">
          <Link href="/templates#category-sales" className="inline-flex items-center justify-center rounded-xl bg-slate-950 px-6 py-3 text-sm font-semibold text-white transition hover:bg-violet-700 dark:bg-white dark:text-slate-950 dark:hover:bg-violet-100">Explore this workflow <span aria-hidden="true" className="ml-2">→</span></Link>
          <p className="text-xs text-slate-500 dark:text-slate-400">Built from LaylaFlow’s “Lead capture & AI qualification” starter template.</p>
        </div>
      </div>
    </section>
  )
}
