import { WORKFLOW_TEMPLATES } from '@/lib/workflow-templates'
import { canUseTemplate } from '@/lib/template-plans'
import type { WorkflowTemplate } from '@/lib/template-helpers'

export type BuiltinTemplateResult =
  | { kind: 'ok'; template: WorkflowTemplate }
  | { kind: 'not_found' }
  | { kind: 'upgrade_required'; id: string; name: string }

/** The steps of a built-in template, or the reason they are withheld. A locked template's steps are never returned. */
export function resolveBuiltinTemplate(id: string, plan: unknown): BuiltinTemplateResult {
  const template = WORKFLOW_TEMPLATES.find(t => t.id === id)
  if (!template) return { kind: 'not_found' }
  if (!canUseTemplate(plan, template)) return { kind: 'upgrade_required', id: template.id, name: template.name }
  return { kind: 'ok', template: structuredClone(template) }
}
