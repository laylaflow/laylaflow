'use client'

import { motion } from 'framer-motion'
import { Check, Lock, Sparkles } from 'lucide-react'
import { useAppStore } from '@/lib/store'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { TEMPLATE_CATALOG } from '@/lib/template-catalog'
import { FREE_PREMIUM_TEMPLATE_IDS, normalizePlan } from '@/lib/template-plans'

const UPGRADE_URL = process.env.NEXT_PUBLIC_UPGRADE_URL?.trim() || ''

export default function UpgradePage() {
  const org = useAppStore(s => s.org)
  const navigate = useAppStore(s => s.navigate)
  const plan = normalizePlan(org?.plan)
  const premium = TEMPLATE_CATALOG.filter(t => t.premium)
  const free = premium.filter(t => FREE_PREMIUM_TEMPLATE_IDS.includes(t.id))
  const locked = premium.filter(t => !FREE_PREMIUM_TEMPLATE_IDS.includes(t.id))
  const unlocked = plan !== 'free'

  return (
    <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} className="mx-auto max-w-3xl space-y-6 p-6" data-testid="upgrade-page">
      <div>
        <div className="flex items-center gap-2">
          <Sparkles className="h-5 w-5 text-amber-500" />
          <h1 className="text-xl font-semibold text-slate-800">Upgrade your plan</h1>
        </div>
        <p className="mt-1 text-sm text-slate-500">
          Your organization is on the <Badge variant="outline" className="mx-1 capitalize">{plan}</Badge> plan.
          {unlocked ? ' Every premium template is unlocked.' : ' Pro and Enterprise unlock every premium template.'}
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Card className={unlocked ? '' : 'border-slate-300'}>
          <CardHeader>
            <CardTitle className="text-base">Free</CardTitle>
            <CardDescription>For trying FlowPilot</CardDescription>
          </CardHeader>
          <CardContent className="space-y-1.5 text-sm text-slate-600">
            <Line>All {TEMPLATE_CATALOG.length - premium.length} starter templates</Line>
            <Line>{free.length} premium templates to try</Line>
          </CardContent>
        </Card>
        <Card className="border-amber-300 bg-amber-50/30">
          <CardHeader>
            <CardTitle className="text-base">Pro and Enterprise</CardTitle>
            <CardDescription>For running real automations</CardDescription>
          </CardHeader>
          <CardContent className="space-y-1.5 text-sm text-slate-600">
            <Line>Everything in Free</Line>
            <Line>All {premium.length} premium templates</Line>
          </CardContent>
        </Card>
      </div>

      {!unlocked && (
        <Card>
          <CardHeader>
            <CardTitle className="text-sm">What an upgrade unlocks ({locked.length} templates)</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="grid gap-1.5 sm:grid-cols-2" data-testid="upgrade-locked-list">
              {locked.map(t => (
                <li key={t.id} className="flex items-start gap-1.5 text-xs text-slate-600">
                  <Lock className="mt-0.5 h-3 w-3 shrink-0 text-slate-400" />
                  <span>{t.name}</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      <div className="flex flex-wrap items-center gap-3">
        {unlocked ? (
          <Button onClick={() => navigate('canvas')}>Back to the editor</Button>
        ) : UPGRADE_URL ? (
          <Button asChild className="bg-amber-500 hover:bg-amber-600">
            <a href={UPGRADE_URL} target="_blank" rel="noopener noreferrer" data-testid="upgrade-link">Upgrade now</a>
          </Button>
        ) : (
          <p className="text-sm text-slate-500" data-testid="upgrade-pending">
            Use Plans and billing to upgrade online. If it does not work yet, contact the FlowPilot team to upgrade.
          </p>
        )}
        <Button variant="outline" onClick={() => navigate('billing')} data-testid="open-billing">Plans and billing</Button>
        <Button variant="ghost" onClick={() => navigate('org-settings')}>Organization settings</Button>
      </div>
    </motion.div>
  )
}

function Line({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex items-start gap-1.5">
      <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600" />
      <span>{children}</span>
    </p>
  )
}
