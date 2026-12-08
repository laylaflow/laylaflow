'use client'

import { useState } from 'react'
import { CheckCircle2, CircleDashed, Loader2, XCircle } from 'lucide-react'
import { api } from '@/lib/api-client'
import { runSystemCheck, SYSTEM_CHECK_STEPS, type CheckApi, type CheckStep } from '@/lib/system-check'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

const initialSteps = (): CheckStep[] => SYSTEM_CHECK_STEPS.map(step => ({ id: step.id, label: step.label, status: 'pending' }))

/** Runs a quick end-to-end check on the live site and explains any failure in plain words. */
export function SystemCheckCard() {
  const [steps, setSteps] = useState<CheckStep[]>(initialSteps)
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<'passed' | 'failed' | null>(null)

  async function start() {
    setRunning(true)
    setResult(null)
    setSteps(initialSteps())
    try {
      const outcome = await runSystemCheck(api as unknown as CheckApi, { onStep: setSteps })
      setSteps(outcome.steps)
      setResult(outcome.passed ? 'passed' : 'failed')
    } finally {
      setRunning(false)
    }
  }

  return (
    <Card data-testid="system-check-card">
      <CardHeader>
        <CardTitle>System check</CardTitle>
        <CardDescription>
          Runs a quick test on this site: it loads your data, saves a tiny workflow, runs it, then deletes it. Nothing is sent to anyone.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <ul className="space-y-2" aria-live="polite">
          {steps.map(step => (
            <li key={step.id} className="flex items-start gap-2 text-sm" data-status={step.status}>
              {step.status === 'ok' && <CheckCircle2 className="mt-0.5 h-4 w-4 flex-none text-emerald-600" />}
              {step.status === 'failed' && <XCircle className="mt-0.5 h-4 w-4 flex-none text-red-600" />}
              {step.status === 'running' && <Loader2 className="mt-0.5 h-4 w-4 flex-none animate-spin text-violet-600" />}
              {step.status === 'pending' && <CircleDashed className="mt-0.5 h-4 w-4 flex-none text-slate-300" />}
              <div>
                <p className={step.status === 'failed' ? 'font-medium text-red-700' : 'text-slate-700'}>{step.label}</p>
                {step.status === 'failed' && (
                  <p className="mt-0.5 text-xs text-slate-600">
                    {step.help}
                    {step.detail ? <span className="block text-slate-400">Detail: {step.detail}</span> : null}
                  </p>
                )}
              </div>
            </li>
          ))}
        </ul>
        {result === 'passed' && <p className="text-sm font-medium text-emerald-700">All good. Sign-in, your data and the background worker work on this site.</p>}
        {result === 'failed' && <p className="text-sm font-medium text-red-700">Something needs attention. Send the red line above to your developer.</p>}
        <Button onClick={() => void start()} disabled={running} data-testid="system-check-run">
          {running ? 'Checking…' : result ? 'Run again' : 'Run system check'}
        </Button>
      </CardContent>
    </Card>
  )
}
