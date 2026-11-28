import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { PublicForm } from '@/components/forms/public-form'
import { getPublicForm } from '@/services/form-handler'

export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Form', robots: { index: false, follow: false } }

export default async function FormPage({ params }: { params: Promise<{ path: string }> }) {
  const { path } = await params
  if (!/^[a-zA-Z0-9_-]{1,200}$/.test(path)) notFound()
  const result = await getPublicForm(path)
  if (!result.ok || !result.form) notFound()
  return <PublicForm path={path} form={result.form} />
}
