'use client'

import { useCallback, useEffect, useState } from 'react'
import { toast } from 'sonner'
import { FileText } from 'lucide-react'
import { api, fetchWithTimeout, getAccessToken } from '@/lib/api-client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'

interface Profile { legalName: string | null; billingEmail: string | null; addressLine: string | null; city: string | null; postalCode: string | null; country: string | null; taxId: string | null }
interface CreditNote { id: string; payment_id: string; credit_note_number: string; currency: string; amount_minor: number; tax_minor: number; reason: string | null; issued_at: string }
interface Payment { id: string; invoice_number: string; provider: string; plan: string; currency: string; amount_minor: number; tax_minor: number; tax_label: string | null; paid_at: string }

const FIELDS: Array<{ key: keyof Profile; label: string; placeholder?: string; maxLength: number }> = [
  { key: 'legalName', label: 'Company or full name', maxLength: 200 },
  { key: 'billingEmail', label: 'Billing email', maxLength: 254 },
  { key: 'addressLine', label: 'Address', maxLength: 300 },
  { key: 'city', label: 'City', maxLength: 120 },
  { key: 'postalCode', label: 'Postal code', maxLength: 20 },
  { key: 'country', label: 'Country (2 letters)', placeholder: 'NG', maxLength: 2 },
  { key: 'taxId', label: 'Tax / VAT number', maxLength: 40 },
]

const money = (minor: number, currency: string) => {
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(minor / 100) } catch { return `${(minor / 100).toFixed(2)} ${currency}` }
}

/** Billing details for receipts, and the payment history with a printable receipt for each payment. */
export function BillingDetailsCard() {
  const [profile, setProfile] = useState<Profile | null>(null)
  const [payments, setPayments] = useState<Payment[] | null>(null)
  const [creditNotes, setCreditNotes] = useState<CreditNote[]>([])
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    const [p, pay, notes] = await Promise.all([api.get<Profile>('/api/v1/billing/profile'), api.get<Payment[]>('/api/v1/billing/payments'), api.get<CreditNote[]>('/api/v1/billing/credit-notes')])
    if (p.success && p.data) setProfile(p.data)
    if (pay.success && pay.data) setPayments(pay.data)
    if (notes.success && notes.data) setCreditNotes(notes.data)
  }, [])
  useEffect(() => { void load().catch(() => {}) }, [load])

  async function save() {
    if (!profile) return
    setSaving(true)
    try {
      const response = await api.put<Profile>('/api/v1/billing/profile', profile)
      if (!response.success) throw new Error(response.error)
      if (response.data) setProfile(response.data)
      toast.success('Billing details saved. New receipts will use them.')
    } catch (error) { toast.error(error instanceof Error ? error.message : 'Could not save billing details') } finally { setSaving(false) }
  }

  // The receipt route needs the sign-in token, so a plain link would be refused. Fetch it, then show it in a new tab.
  async function openDocument(path: string, failure: string) {
    try {
      const res = await fetchWithTimeout(path, { headers: { Authorization: `Bearer ${getAccessToken() ?? ''}` } })
      if (!res.ok) throw new Error(failure)
      const url = URL.createObjectURL(new Blob([await res.text()], { type: 'text/html' }))
      window.open(url, '_blank', 'noopener')
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (error) { toast.error(error instanceof Error ? error.message : failure) }
  }
  const openReceipt = (id: string) => openDocument(`/api/v1/billing/payments/${encodeURIComponent(id)}/receipt`, 'The receipt could not be loaded')
  const openCreditNote = (id: string) => openDocument(`/api/v1/billing/credit-notes/${encodeURIComponent(id)}`, 'The credit note could not be loaded')

  const receiptNumbers = new Map((payments ?? []).map(p => [p.id, p.invoice_number] as const))

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg flex items-center gap-2"><FileText className="h-5 w-5" aria-hidden /> Billing details and receipts</CardTitle>
        <CardDescription>Shown on receipts. A receipt keeps the details it was issued with, so changing them later does not alter old receipts.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {profile && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {FIELDS.map(f => (
              <div key={f.key} className="space-y-1">
                <Label htmlFor={`bill-${f.key}`} className="text-xs">{f.label}</Label>
                <Input id={`bill-${f.key}`} value={profile[f.key] ?? ''} maxLength={f.maxLength} placeholder={f.placeholder}
                  onChange={e => setProfile({ ...profile, [f.key]: f.key === 'country' ? e.target.value.toUpperCase() : e.target.value })} />
              </div>
            ))}
          </div>
        )}
        <Button size="sm" disabled={saving || !profile} onClick={save}>{saving ? 'Saving…' : 'Save details'}</Button>

        <div>
          <h3 className="text-sm font-semibold text-slate-800 mb-2">Payment history</h3>
          {payments === null ? <p className="text-sm text-slate-500">Loading…</p> : payments.length === 0 ? (
            <p className="text-sm text-slate-500">No payments yet.</p>
          ) : (
            <ul className="divide-y divide-slate-100 text-sm">
              {payments.map(p => (
                <li key={p.id} className="flex items-center justify-between gap-3 py-2">
                  <span className="min-w-0">
                    <span className="font-medium text-slate-800">{p.invoice_number}</span>
                    <span className="ml-2 text-slate-500">{new Date(p.paid_at).toLocaleDateString()} · {p.plan} · {p.provider}</span>
                  </span>
                  <span className="flex items-center gap-3 shrink-0">
                    <span className="tabular-nums">{money(p.amount_minor, p.currency)}{p.tax_minor > 0 ? <span className="text-slate-400"> ({p.tax_label} {money(p.tax_minor, p.currency)})</span> : null}</span>
                    <Button size="sm" variant="outline" onClick={() => openReceipt(p.id)}>Receipt</Button>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
        {creditNotes.length > 0 && (
          <div>
            <h3 className="text-sm font-semibold text-slate-800 mb-2">Refunds</h3>
            <ul className="divide-y divide-slate-100 text-sm" data-testid="credit-notes-list">
              {creditNotes.map(n => (
                <li key={n.id} className="flex items-center justify-between gap-3 py-2">
                  <span className="min-w-0">
                    <span className="font-medium text-slate-800">{n.credit_note_number}</span>
                    <span className="ml-2 text-slate-500">{new Date(n.issued_at).toLocaleDateString()}{receiptNumbers.get(n.payment_id) ? ` · for ${receiptNumbers.get(n.payment_id)}` : ''}</span>
                  </span>
                  <span className="flex items-center gap-3 shrink-0">
                    <span className="tabular-nums">−{money(n.amount_minor, n.currency)}</span>
                    <Button size="sm" variant="outline" onClick={() => openCreditNote(n.id)}>Credit note</Button>
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
