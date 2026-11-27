import { PublicForm } from '@/components/forms/public-form'
import { getPublicForm } from '@/services/form-handler'
import logger from '@/lib/logger'

/**
 * Embeds the configured, active public workflow form on the marketing page.
 * The path stays server-side; the public form API only exposes declared fields.
 *
 * Configure LAYLAFLOW_PUBLIC_LEAD_FORM_PATH with the path of the active
 * lead-capture webhook after the workflow has been published and provisioned.
 */
export async function FeaturedLeadForm() {
  const path = process.env.LAYLAFLOW_PUBLIC_LEAD_FORM_PATH?.trim()
  if (!path || !/^[a-zA-Z0-9_-]{1,200}$/.test(path)) return null

  let form: Awaited<ReturnType<typeof getPublicForm>>['form']
  try {
    const result = await getPublicForm(path)
    if (!result.ok || !result.form) return null
    form = result.form
  } catch (error) {
    logger.error({ error, path }, 'Featured public lead form could not be loaded')
    return null
  }

  return (
    <div className="mx-auto mt-10 w-full max-w-2xl rounded-3xl border border-violet-200 bg-white p-5 shadow-xl shadow-violet-950/5 dark:border-violet-900 dark:bg-slate-950 sm:p-8">
      <PublicForm path={path} form={form} embedded />
    </div>
  )
}
