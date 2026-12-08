import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { OfficePublicForm } from '@/components/office/office-public-form'
import { FORM_CODE_PATTERN } from '@/services/virtual-office/office-form-rules'
import { findPublicForm } from '@/services/virtual-office/office-intake-form'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Contact', robots: { index: false, follow: false } }

export default async function OfficeFormPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params
  if (!FORM_CODE_PATTERN.test(code)) notFound()
  const form = await findPublicForm(code)
  if (!form) notFound()
  return <OfficePublicForm code={code} title={form.title} intro={form.intro} />
}
