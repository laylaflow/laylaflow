// ===== Landing — the decision log of one real run =====
//
// The receipt mirrors the featured template's actual high-intent lane
// ("Lead capture & AI qualification"): form → lead brief → playbook and
// past leads → AI qualification → verification pass → approval pause →
// WhatsApp reply + team note + email copy + sheet log. Every timestamped
// entry corresponds to a step that exists in that template.

const ENTRIES: Array<{
  time: string
  text: string
  tone?: 'pause' | 'human' | 'sent'
}> = [
  { time: '13:42:01', text: 'Form received: Ana Lopez · Acme Ltd · “I need a quote for 50 licenses of your team plan”' },
  { time: '13:42:01', text: 'Lead brief written · sales playbook and past leads read' },
  { time: '13:42:03', text: 'AI qualified the lead: intent high, reply drafted (a draft only, nothing sends itself)' },
  { time: '13:42:04', text: 'Verification pass for high-intent leads: a checks note prepared for the approver' },
  { time: '13:42:04', text: 'Run paused · “Approve high-intent reply” waits for a person', tone: 'pause' },
  { time: '13:42:31', text: 'Approved by you', tone: 'human' },
  { time: '13:42:32', text: 'WhatsApp reply sent · #sales-leads noted · email copy sent', tone: 'sent' },
  { time: '13:42:32', text: 'Lead logged in the Leads sheet · status “Contacted”', tone: 'sent' },
]

const TONE_CLASSES: Record<string, string> = {
  pause: 'border-amber-300 bg-amber-50 dark:border-amber-500/40 dark:bg-amber-500/10',
  human: 'border-emerald-300 bg-emerald-50 dark:border-emerald-500/40 dark:bg-emerald-500/10',
  sent: 'border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-800/60',
}

export function RunReceipt() {
  return (
    <div className="mx-auto mt-10 max-w-2xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-950">
      <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50 px-4 py-2.5 dark:border-slate-800 dark:bg-slate-900">
        <p className="font-mono text-xs font-medium text-slate-600 dark:text-slate-300">Run #0412 · Lead capture &amp; AI qualification</p>
        <p className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400">Completed</p>
      </div>
      <ol className="divide-y divide-slate-100 dark:divide-slate-800">
        {ENTRIES.map((entry, i) => (
          <li key={i} className={`flex gap-3 border-l-2 px-4 py-2.5 ${TONE_CLASSES[entry.tone || ''] || 'border-transparent dark:border-transparent'}`}>
            <time className="shrink-0 pt-0.5 font-mono text-[11px] tabular-nums text-slate-400 dark:text-slate-500">{entry.time}</time>
            <p className={`text-sm leading-snug ${entry.tone === 'pause' ? 'font-semibold text-amber-900 dark:text-amber-300' : entry.tone === 'human' ? 'font-semibold text-emerald-800 dark:text-emerald-300' : 'text-slate-700 dark:text-slate-300'}`}>
              {entry.text}
            </p>
          </li>
        ))}
      </ol>
      <p className="border-t border-slate-100 bg-slate-50 px-4 py-2.5 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
        Every run keeps a record like this: inputs, outputs, and the human decisions in between. That record is what makes the automation auditable.
      </p>
    </div>
  )
}
