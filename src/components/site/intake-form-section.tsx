import logger from '@/lib/logger'
import { IntakeForm, type IntakeField } from '@/components/site/intake-form'

interface Props {
  /** Public form path of a published workflow form trigger, or empty to use the built-in form. */
  envPath: string | undefined
  endpoint: string
  fields: IntakeField[]
  submitLabel: string
  successTitle: string
  successBody: string
}

/**
 * Renders the workflow-powered public form when an intake form path is
 * configured (for example LAYLAFLOW_BUILDER_FORM_PATH pointing at a published
 * form trigger), so submissions run the full builder-qualification or
 * investor-brief workflow. Otherwise renders the built-in intake form, which
 * stores the row server-side for manual review. The workflow modules are
 * imported only when a path is configured, so the page renders on deployments
 * that have not wired a form trigger yet.
 */
export async function SiteIntakeForm({ envPath, endpoint, fields, submitLabel, successTitle, successBody }: Props) {
  const path = envPath?.trim()
  if (!path || !/^[a-zA-Z0-9_-]{1,200}$/.test(path)) {
    return <IntakeForm endpoint={endpoint} fields={fields} submitLabel={submitLabel} successTitle={successTitle} successBody={successBody} />
  }

  const [{ PublicForm }, { getPublicForm }] = await Promise.all([
    import('@/components/forms/public-form'),
    import('@/services/form-handler'),
  ])
  let configured: Awaited<ReturnType<typeof getPublicForm>>['form'] | null = null
  try {
    const result = await getPublicForm(path)
    if (result.ok && result.form) configured = result.form
  } catch (error) {
    logger.error({ error, path }, 'Configured intake form could not be loaded; falling back to the built-in intake form')
  }
  if (configured) return <PublicForm path={path} form={configured} embedded />
  return <IntakeForm endpoint={endpoint} fields={fields} submitLabel={submitLabel} successTitle={successTitle} successBody={successBody} />
}
