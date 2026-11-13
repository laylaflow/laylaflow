/**
 * Rewrites PREMIUM_CATALOG in src/lib/template-catalog.ts from
 * src/lib/premium-templates.ts. Run after changing a premium template:
 *   bun run scripts/generate-template-catalog.ts
 * Test 143 fails if the catalog and the templates disagree.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { PREMIUM_TEMPLATES } from '../src/lib/premium-templates'
import { describeSetupItem, templateSetup } from '../src/lib/template-insert'

const rows = PREMIUM_TEMPLATES.map(t => ({
  id: t.id,
  name: t.name,
  description: t.description,
  category: t.category,
  nodeCount: t.definition.nodes.length,
  edgeCount: t.definition.edges.length,
  nodeTypes: t.definition.nodes.slice(0, 5).map(x => x.type as string),
  needs: templateSetup(t.definition).map(describeSetupItem),
}))

const file = 'src/lib/template-catalog.ts'
const source = readFileSync(file, 'utf8')
const start = source.indexOf('export const PREMIUM_CATALOG: PremiumEntry[] = ')
const end = source.indexOf('\n\nexport const TEMPLATE_CATALOG')
if (start < 0 || end < 0) throw new Error('Could not find PREMIUM_CATALOG in ' + file)
writeFileSync(file, source.slice(0, start) + 'export const PREMIUM_CATALOG: PremiumEntry[] = ' + JSON.stringify(rows, null, 2) + source.slice(end))
console.log(`Wrote ${rows.length} premium entries to ${file}`)
