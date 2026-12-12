import { describe, expect, it } from 'bun:test'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { WORKFLOW_TEMPLATES } from '@/lib/workflow-templates'
import { PREMIUM_TEMPLATES } from '@/lib/premium-templates'
import { STARTER_TEMPLATES } from '@/lib/starter-templates'
import { PREMIUM_CATALOG, TEMPLATE_CATALOG } from '@/lib/template-catalog'
import { FREE_PREMIUM_TEMPLATE_IDS, canUseTemplate, normalizePlan } from '@/lib/template-plans'
import { catalogShape, describeSetupItem, templateSetup } from '@/lib/template-insert'
import { resolveBuiltinTemplate } from '@/services/builtin-templates'

const premium = PREMIUM_TEMPLATES
const locked = premium.filter(t => !FREE_PREMIUM_TEMPLATE_IDS.includes(t.id))

describe('template plan rules', () => {
  it('splits the catalog into free starters and premium templates, and flags only premium ones', () => {
    expect(STARTER_TEMPLATES.length).toBeGreaterThanOrEqual(15)
    expect(premium.length).toBeGreaterThanOrEqual(195)
    expect(STARTER_TEMPLATES.some(t => t.premium)).toBe(false)
    expect(premium.every(t => t.premium === true)).toBe(true)
    expect(WORKFLOW_TEMPLATES.length).toBe(STARTER_TEMPLATES.length + premium.length)
  })
  it('four premium templates are free, the rest need Pro or Enterprise', () => {
    expect(FREE_PREMIUM_TEMPLATE_IDS.length).toBe(4)
    for (const id of FREE_PREMIUM_TEMPLATE_IDS) expect(premium.some(t => t.id === id)).toBe(true)
    expect(locked.length).toBe(premium.length - FREE_PREMIUM_TEMPLATE_IDS.length)
    for (const t of STARTER_TEMPLATES) expect(canUseTemplate('free', t)).toBe(true)
    for (const t of premium) {
      expect(canUseTemplate('pro', t)).toBe(true)
      expect(canUseTemplate('enterprise', t)).toBe(true)
      expect(canUseTemplate('free', t)).toBe(FREE_PREMIUM_TEMPLATE_IDS.includes(t.id))
    }
  })
  it('a missing or unknown plan counts as free', () => {
    for (const bad of [undefined, null, '', 'PRO', 'admin', 5, {}]) {
      expect(normalizePlan(bad)).toBe('free')
      for (const t of locked) expect(canUseTemplate(bad, t)).toBe(false)
    }
  })
})

describe('server hands out premium steps only after the plan check', () => {
  it('free: starters and free premium come back, locked ones never carry their steps', () => {
    for (const t of STARTER_TEMPLATES) expect(resolveBuiltinTemplate(t.id, 'free').kind).toBe('ok')
    for (const id of FREE_PREMIUM_TEMPLATE_IDS) expect(resolveBuiltinTemplate(id, 'free').kind).toBe('ok')
    for (const t of locked) {
      const r = resolveBuiltinTemplate(t.id, 'free')
      expect(r.kind).toBe('upgrade_required')
      expect(JSON.stringify(r)).not.toContain('nodes')
      expect(JSON.stringify(r)).not.toContain('definition')
    }
  })
  it('pro and enterprise get every template, as a copy', () => {
    for (const plan of ['pro', 'enterprise']) {
      for (const t of WORKFLOW_TEMPLATES) {
        const r = resolveBuiltinTemplate(t.id, plan)
        expect(r.kind).toBe('ok')
        if (r.kind === 'ok') { expect(r.template.definition.nodes.length).toBe(t.definition.nodes.length); expect(r.template).not.toBe(t) }
      }
    }
  })
  it('an unknown id is not found, and a bad plan is treated as free', () => {
    expect(resolveBuiltinTemplate('nope', 'pro').kind).toBe('not_found')
    expect(resolveBuiltinTemplate(locked[0].id, undefined).kind).toBe('upgrade_required')
  })
})

describe('catalog matches the real templates', () => {
  it('has every template and each premium entry matches its definition', () => {
    expect(TEMPLATE_CATALOG.length).toBe(WORKFLOW_TEMPLATES.length)
    expect(PREMIUM_CATALOG.map(c => c.id)).toEqual(premium.map(t => t.id))
    for (const t of premium) {
      const c = PREMIUM_CATALOG.find(x => x.id === t.id)!
      expect({ name: c.name, description: c.description, category: c.category }).toEqual({ name: t.name, description: t.description, category: t.category })
      const shape = catalogShape(t.definition)
      expect(c.nodeCount).toBe(shape.nodeCount)
      expect(c.edgeCount).toBe(shape.edgeCount)
      expect(c.nodeTypes).toEqual(shape.nodeTypes)
      expect(c.needs).toEqual(templateSetup(t.definition).map(describeSetupItem))
    }
  })
})

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return name === '__tests__' ? [] : sourceFiles(p)
    return /\.(ts|tsx)$/.test(name) ? [p] : []
  })
}

describe('premium steps stay out of the browser bundle', () => {
  it('only server code imports the premium or all-templates modules', () => {
    const allowed = new Set(['src/services/builtin-templates.ts', 'src/lib/workflow-templates.ts'])
    const offenders: string[] = []
    for (const file of sourceFiles('src')) {
      const text = readFileSync(file, 'utf8')
      const re = /import\s+(type\s+)?[^;]*?from\s+['"]@\/lib\/(premium-templates|workflow-templates)['"]/g
      for (const m of text.matchAll(re)) {
        if (m[1]) continue // a type-only import is erased
        if (!allowed.has(file)) offenders.push(file)
      }
    }
    expect(offenders).toEqual([])
  })
  it('no component or store file mentions a premium template step by importing it', () => {
    for (const file of sourceFiles('src/components').concat('src/lib/store.ts')) {
      const text = readFileSync(file, 'utf8')
      expect(text.includes('premium-templates')).toBe(false)
    }
  })
})
