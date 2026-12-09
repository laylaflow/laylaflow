/**
 * What the gallery shows for every template: name, description, category, the
 * "Needs" line and a small preview. No steps. Safe in the browser bundle.
 *
 * The built-in template records have been removed. Keep the catalog types,
 * derivation logic and public exports stable for the existing gallery/API.
 */
import { STARTER_TEMPLATES } from '@/lib/starter-templates'
import { catalogShape, describeSetupItem, templateSetup } from '@/lib/template-insert'

export interface TemplateCatalogEntry {
  id: string
  name: string
  description: string
  category: string
  premium: boolean
  nodeCount: number
  edgeCount: number
  /** Types of the first five steps, for the colored dots on the card. */
  nodeTypes: string[]
  /** What the user still has to connect, already worded for display. */
  needs: string[]
}

type PremiumEntry = Omit<TemplateCatalogEntry, 'premium'>

export const PREMIUM_CATALOG: PremiumEntry[] = []

export const TEMPLATE_CATALOG: TemplateCatalogEntry[] = [
  ...STARTER_TEMPLATES.map(t => ({
    id: t.id, name: t.name, description: t.description, category: t.category, premium: false,
    ...catalogShape(t.definition),
    needs: templateSetup(t.definition).map(describeSetupItem),
  })),
  ...PREMIUM_CATALOG.map(t => ({ ...t, premium: true })),
]

export function catalogCategories(): string[] {
  return [...new Set(TEMPLATE_CATALOG.map(t => t.category))]
}
