/**
 * All built-in templates (starters + premium) in one list. SERVER AND TESTS
 * ONLY: this imports the premium definitions, so a component must never
 * import it. The browser uses src/lib/template-catalog.ts (names,
 * descriptions and locks only) and asks the server for a premium template's
 * steps. Test 143 asserts the exact counts.
 */

import { STARTER_TEMPLATES } from '@/lib/starter-templates'
import { PREMIUM_TEMPLATES } from '@/lib/premium-templates'
import type { WorkflowTemplate } from '@/lib/template-helpers'

export type { WorkflowTemplate } from '@/lib/template-helpers'

export const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [...STARTER_TEMPLATES, ...PREMIUM_TEMPLATES]

/**
 * Return the unique categories present in the catalog, in first-seen
 * order. Used by the gallery UI to render category tabs.
 */
export function templateCategories(): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const t of WORKFLOW_TEMPLATES) {
    if (!seen.has(t.category)) {
      seen.add(t.category)
      out.push(t.category)
    }
  }
  return out
}

/**
 * Find a template by id. Returns null if not found.
 */
export function findTemplate(id: string): WorkflowTemplate | null {
  return WORKFLOW_TEMPLATES.find(t => t.id === id) ?? null
}
