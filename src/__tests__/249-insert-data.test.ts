import { describe, expect, test } from 'bun:test'
import fs from 'node:fs'
import path from 'node:path'
import { insertAtCaret, insertableGroups, pathPart, upstreamNodeIds, usableColumn, realValueItems } from '@/lib/insert-data'
import { resolveWorkflowTemplates, splitTemplatePath } from '@/services/workflow-template'
import { itemContext } from '@/services/for-each'
import type { WorkflowDefinition } from '@/lib/types'

const node = (id: string, type: string, data: Record<string, unknown> = {}) => ({ id, type, position: { x: 0, y: 0 }, data })
const edge = (source: string, target: string) => ({ id: `${source}-${target}`, source, target })

// webhook -> find rows (Leads) -> send message (runs once per matching row)
const def = {
  nodes: [
    node('hook', 'webhook_trigger'),
    node('leads', 'data_store', { operation: 'find', storeName: 'Leads', label: 'Find approved leads' }),
    node('send', 'slack_message', { forEach: '{{ leads.records }}' }),
  ],
  edges: [edge('hook', 'leads'), edge('leads', 'send')],
  variables: [],
} as unknown as WorkflowDefinition

const columns = { Leads: ['Name', 'Post date', 'Status', 'Password', "it's"] }

describe('insert data list', () => {
  test('exposes the incoming trigger payload and normalized Meta social events', () => {
    const groups = insertableGroups(def, 'send')
    const trigger = groups.find(group => group.id === '__trigger')!
    expect(trigger.items.map(item => item.ref)).toContain('{{ trigger }}')
    expect(trigger.items.map(item => item.ref)).toContain('{{ trigger.socialEvent }}')
    expect(trigger.items.map(item => item.ref)).toContain('{{ trigger.socialEvents }}')
    expect(trigger.items.find(item => item.ref === '{{ trigger.socialEvents }}')?.hint).toContain('Sub Workflow')
    expect(trigger.items.find(item => item.ref === '{{ trigger.socialEvents }}')?.hint).toContain('Run once per item')
  })

  test('earlier steps are listed nearest first, and a step never lists itself', () => {
    expect(upstreamNodeIds(def, 'send')).toEqual(['leads', 'hook'])
    expect(upstreamNodeIds(def, 'hook')).toEqual([])
  })

  test('a loop in the graph does not hang the list', () => {
    const looped = { ...def, edges: [...def.edges, edge('send', 'hook')] } as WorkflowDefinition
    expect(upstreamNodeIds(looped, 'send').sort()).toEqual(['hook', 'leads'])
  })

  test('table columns are listed by name for the matching row, with the right references', () => {
    const groups = insertableGroups(def, 'send', { columnsByStore: columns })
    const leads = groups.find(g => g.id === 'leads')!
    expect(leads.title).toBe('Find approved leads')
    const refs = Object.fromEntries(leads.items.map(i => [i.label, i.ref]))
    expect(refs['Name (first match)']).toBe('{{ leads.first.value.Name }}')
    expect(refs['Post date (first match)']).toBe('{{ leads.first.value["Post date"] }}')
    expect(refs['All matching rows']).toBe('{{ leads.records }}')
  })

  test('columns the engine would refuse are not offered', () => {
    const leads = insertableGroups(def, 'send', { columnsByStore: columns }).find(g => g.id === 'leads')!
    const labels = leads.items.map(i => i.label)
    expect(labels).not.toContain('Password (first match)')
    expect(labels).not.toContain("it's (first match)")
    expect(usableColumn('Status')).toBe(true)
    expect(usableColumn('api_key')).toBe(false)
  })

  test('a step set to run once per item offers this item and its columns', () => {
    const item = insertableGroups(def, 'send', { columnsByStore: columns }).find(g => g.id === '__item')!
    const refs = item.items.map(i => i.ref)
    expect(refs).toContain('{{ item.value.Name }}')
    expect(refs).toContain('{{ item.value["Post date"] }}')
    expect(refs).toContain('{{ index }}')
    expect(insertableGroups(def, 'leads').some(g => g.id === '__item')).toBe(false)
  })

  test('before the columns have loaded the table still lists its fixed outputs', () => {
    const leads = insertableGroups(def, 'send').find(g => g.id === 'leads')!
    expect(leads.items.map(i => i.ref)).toContain('{{ leads.found }}')
  })

  test('other steps list the fields they produce', () => {
    const hook = insertableGroups(def, 'send').find(g => g.id === 'hook')!
    expect(hook.items.map(i => i.ref)).toContain('{{ hook.body }}')
  })

  test('operation changes what a table step offers', () => {
    const add = { ...def, nodes: def.nodes.map(n => (n.id === 'leads' ? { ...n, data: { ...n.data, operation: 'add' } } : n)) } as WorkflowDefinition
    const refs = insertableGroups(add, 'send', { columnsByStore: columns }).find(g => g.id === 'leads')!.items.map(i => i.ref)
    expect(refs).toContain('{{ leads.row.Name }}')
    expect(refs).toContain('{{ leads.key }}')
  })

  test('path parts and caret insertion', () => {
    expect(pathPart('Name')).toBe('.Name')
    expect(pathPart('Post date')).toBe('["Post date"]')
    expect(insertAtCaret('Hello , bye', 6, 6, '{{ a }}')).toEqual({ value: 'Hello {{ a }}, bye', caret: 13 })
    expect(insertAtCaret('abc', 1, 2, 'X')).toEqual({ value: 'aXc', caret: 2 })
    expect(insertAtCaret('abc', 99, 99, 'X').value).toBe('abcX')
  })
})

describe('the engine reads what the picker inserts', () => {
  test('plain paths still split exactly as before', () => {
    expect(splitTemplatePath('a.b.c')).toEqual(['a', 'b', 'c'])
    expect(splitTemplatePath(' a..b ')).toEqual(['a', 'b'])
  })

  test('quoted parts hold spaces and dots; malformed paths are refused', () => {
    expect(splitTemplatePath('leads.first.value["Post date"]')).toEqual(['leads', 'first', 'value', 'Post date'])
    expect(splitTemplatePath("x['a.b'].c")).toEqual(['x', 'a.b', 'c'])
    expect(splitTemplatePath('items[0].text')).toEqual(['items', '0', 'text'])
    expect(splitTemplatePath('items[1]["Post date"]')).toEqual(['items', '1', 'Post date'])
    for (const bad of ['a["b', 'a["b"]c', 'a[]', 'a[-1]', 'a[1.2]', 'a[0]b']) expect(splitTemplatePath(bad)).toBeNull()
  })

  test('numeric bracket indexes resolve array items and quoted keys together', () => {
    const context = { items: [{ text: 'first' }, { text: 'second', 'Post date': 'Tue' }] }
    expect(resolveWorkflowTemplates('{{ items[0].text }} / {{ items[1]["Post date"] }}', context)).toBe('first / Tue')
  })

  test('a message built from picked columns resolves per item', () => {
    const base = { leads: { first: { value: { Name: 'Ada', 'Post date': 'Mon' } } } }
    const ctx = itemContext(base, { key: 'r1', value: { Name: 'Tunde', 'Post date': 'Tue' } }, 1, 2)
    const text = 'Hi {{ item.value.Name }}, see you {{ item.value["Post date"] }} ({{ index }}/{{ total }}). First: {{ leads.first.value.Name }}'
    expect(resolveWorkflowTemplates(text, ctx)).toBe('Hi Tunde, see you Tue (1/2). First: Ada')
  })

  test('blocked names stay blocked even in quotes', () => {
    const ctx = { row: { Password: 'hunter2', Name: 'Ada' } }
    expect(resolveWorkflowTemplates('{{ row["Password"] }}|{{ row["__proto__"] }}|{{ row["constructor"] }}', ctx)).toBe('||')
  })
})

describe('insert data button wiring', () => {
  const panel = fs.readFileSync(path.join(process.cwd(), 'src/components/canvas/property-panel.tsx'), 'utf8')
  const bar = fs.readFileSync(path.join(process.cwd(), 'src/components/canvas/insert-data-bar.tsx'), 'utf8')
  test('the settings panel shows the button and remembers the last text box', () => {
    expect(panel).toContain('<InsertDataBar key={selectedNode.id}')
    expect(panel).toContain('onFocusCapture={event => { if (isInsertTarget(event.target)) lastField.current = event.target }}')
  })
  test('the value is written the way React sees it', () => {
    expect(bar).toContain("dispatchEvent(new Event('input', { bubbles: true }))")
    expect(bar).toContain('onMouseDown={e => e.preventDefault()}')
  })
})

describe('insert data list with real values from the last run', () => {
  const definition = {
    nodes: [
      { id: 'start', type: 'manual_trigger', position: { x: 0, y: 0 }, data: {} },
      { id: 'fetch', type: 'http_request', position: { x: 0, y: 0 }, data: { label: 'Get orders' } },
      { id: 'next', type: 'set_variable', position: { x: 0, y: 0 }, data: {} },
    ],
    edges: [{ id: 'a', source: 'start', target: 'fetch' }, { id: 'b', source: 'fetch', target: 'next' }],
  } as never

  test('lists what the step really returned, with the value it held', () => {
    const groups = insertableGroups(definition, 'next', { lastRun: { fetch: { status: 200, body: { orders: [{ id: 1 }, { id: 2 }], customer: { name: 'Ada' } } } } })
    const group = groups.find(item => item.id === 'fetch')!
    const byRef = Object.fromEntries(group.items.map(item => [item.ref, item.hint]))
    expect(byRef['{{ fetch.status }}']).toBe('200')
    expect(byRef['{{ fetch.body.customer.name }}']).toBe('Ada')
    expect(byRef['{{ fetch.body.orders }}']).toContain('list of 2')
  })
  test('never lists secret-like fields', () => {
    const items = realValueItems('fetch', { clientSecret: 'x', password: 'y', apiKey: 'z', authorization: 'w', ok: true })
    expect(items.map(item => item.label)).toEqual(['ok'])
  })
  test('without a run the list is unchanged', () => {
    expect(insertableGroups(definition, 'next')).toEqual(insertableGroups(definition, 'next', { lastRun: {} }))
  })
  test('deep objects are summarised and the list is bounded', () => {
    const items = realValueItems('fetch', { a: { b: { c: { d: 1 } } }, ...Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`k${i}`, i])) })
    expect(items.find(item => item.ref === '{{ fetch.a.b.c }}')?.hint).toBe('group of fields')
    expect(items.length).toBeLessThanOrEqual(40)
  })
})
