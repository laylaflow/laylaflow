/**
 * Template gallery catalog. Template records have been removed.
 * The catalog types and exports remain stable for existing UI and API code.
 */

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

export const TEMPLATE_CATALOG: TemplateCatalogEntry[] = []
