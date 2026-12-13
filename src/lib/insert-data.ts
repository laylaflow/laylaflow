/**
 * The "Insert data" list: what each earlier step gives, in words, with the reference to put into a field.
 *
 * References use the form the engine reads: {{ step-id.field }}. Inside a step set to run once per item,
 * {{ item.field }} is the current entry. Table (Data Store) steps list their columns by name, so a person
 * picks "Name" or "Caption" and never writes the reference.
 *
 * Pure functions.
 */

import { deriveEdgeSchema } from '@/lib/edge-schema'
import { getNodeTypeConfig } from '@/lib/node-config'
import { isBlockedPathSegment } from '@/lib/template-path'
import type { WorkflowDefinition } from '@/lib/types'
import { SYSTEM_VALUES, VARIABLE_ENVIRONMENT_LABELS, VARIABLE_TYPE_LABELS, type VariableEnvironment, type VariableType } from '@/lib/org-variables'

export interface InsertItem {
  /** What the person sees. */
  label: string
  /** What is put into the field. */
  ref: string
  /** A short example or explanation. */
  hint?: string
}

export interface InsertGroup {
  id: string
  title: string
  items: InsertItem[]
}

const SAFE_STEP_ID = /^[A-Za-z0-9_-]+$/
// A column name can hold spaces ("Post date"), which a dotted path cannot. Those use the quoted form.
const PLAIN_PATH_PART = /^[A-Za-z_][A-Za-z0-9_]*$/

export function ref(path: string): string {
  return `{{ ${path} }}`
}

/** One path part: a plain word stays as is, anything else goes in quotes. */
export function pathPart(name: string): string {
  return PLAIN_PATH_PART.test(name) ? `.${name}` : `["${name}"]`
}

/** Columns the engine can read back: no quotes or backslashes, and nothing it blocks on purpose (passwords, keys). */
export function usableColumn(name: string): boolean {
  return name.length > 0 && !/["'\\\n]/.test(name) && !isBlockedPathSegment(name)
}

/** Steps that come before `nodeId`, nearest first. Loops in the graph are tolerated. */
export function upstreamNodeIds(definition: WorkflowDefinition, nodeId: string): string[] {
  const incoming = new Map<string, string[]>()
  for (const edge of definition.edges) {
    const list = incoming.get(edge.target) ?? []
    list.push(edge.source)
    incoming.set(edge.target, list)
  }
  const order: string[] = []
  const seen = new Set<string>([nodeId])
  let frontier = [nodeId]
  while (frontier.length > 0) {
    const next: string[] = []
    for (const id of frontier) {
      for (const source of incoming.get(id) ?? []) {
        if (seen.has(source)) continue
        seen.add(source)
        order.push(source)
        next.push(source)
      }
    }
    frontier = next
  }
  return order
}

function sampleText(sample: unknown): string | undefined {
  if (sample === undefined || sample === null) return undefined
  const text = typeof sample === 'string' ? sample : JSON.stringify(sample)
  return text.length > 40 ? `${text.slice(0, 37)}…` : text
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

/** What a table step gives, by operation, with one entry per column. */
function tableItems(id: string, data: Record<string, unknown>, columns: string[]): InsertItem[] {
  const op = str(data.operation) || 'get'
  const col = (prefix: string, label: (name: string) => string) =>
    columns.filter(usableColumn).map(name => ({ label: label(name), ref: ref(`${id}.${prefix}${pathPart(name)}`) }))
  if (op === 'find') {
    return [
      ...col('first.value', name => `${name} (first match)`),
      { label: 'Found a match (yes or no)', ref: ref(`${id}.found`) },
      { label: 'Number of matching rows', ref: ref(`${id}.count`) },
      { label: 'All matching rows', ref: ref(`${id}.records`), hint: 'Use in "Run once per item"' },
    ]
  }
  if (op === 'add' || op === 'update') {
    return [
      ...col('row', name => name),
      { label: 'Row key', ref: ref(`${id}.key`) },
    ]
  }
  if (op === 'list') {
    return [
      { label: 'All rows', ref: ref(`${id}.records`), hint: 'Use in "Run once per item"' },
      { label: 'Number of rows', ref: ref(`${id}.count`) },
    ]
  }
  return [
    ...col('value', name => name),
    { label: 'Found (yes or no)', ref: ref(`${id}.found`) },
    { label: 'Value', ref: ref(`${id}.value`) },
  ]
}

/** The columns of the table a "run once per item" list comes from, when it is a table step's rows. */
function itemColumns(definition: WorkflowDefinition, forEach: string, columnsByStore: Record<string, string[]>): string[] {
  const match = /^\s*\{\{\s*([A-Za-z0-9_-]+)\.records\s*\}\}\s*$/.exec(forEach)
  const source = match ? definition.nodes.find(node => node.id === match[1]) : undefined
  if (!source || source.type !== 'data_store') return []
  return columnsByStore[str(source.data?.storeName)] ?? []
}

export interface PickerVariable { key: string; value: string; type?: VariableType | string | null; environment?: VariableEnvironment | string | null; hasValue?: boolean }

const VARIABLE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/

/** Organization variables (one entry per name, with the value each environment holds) for the picker. */
export function variableItems(variables: PickerVariable[]): InsertItem[] {
  const byKey = new Map<string, PickerVariable[]>()
  for (const variable of variables) {
    if (!VARIABLE_NAME.test(variable.key)) continue
    byKey.set(variable.key, [...(byKey.get(variable.key) ?? []), variable])
  }
  return [...byKey.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, rows]) => {
    const type = VARIABLE_TYPE_LABELS[(rows[0].type as VariableType) in VARIABLE_TYPE_LABELS ? rows[0].type as VariableType : 'text']
    // A secret's value never reaches the page: the picker shows its name and a mask only.
    if (rows.some(row => row.hasValue === true)) {
      return { label: `${key} (secret)`, ref: ref(`vars.${key}`), hint: 'SECRET ••••••••' }
    }
    const values = rows
      .map(row => {
        const env = (row.environment as VariableEnvironment) in VARIABLE_ENVIRONMENT_LABELS ? row.environment as VariableEnvironment : 'all'
        const shown = row.value.length > 40 ? `${row.value.slice(0, 40)}…` : row.value || '(empty)'
        return rows.length > 1 || env !== 'all' ? `${VARIABLE_ENVIRONMENT_LABELS[env]}: ${shown}` : shown
      })
      .join(' · ')
    return { label: `${key} (${type})`, ref: ref(`vars.${key}`), hint: values }
  })
}

/** Built-in functions for {{ }} expressions. Each ref is a complete expression, not a path. */
export function functionItems(): InsertItem[] {
  return [
    { label: 'Lowercase', ref: '{{ lower(trigger.name) }}', hint: 'lower(text)' },
    { label: 'Uppercase', ref: '{{ upper(trigger.name) }}', hint: 'upper(text)' },
    { label: 'Trim spaces', ref: '{{ trim(trigger.name) }}', hint: 'trim(text)' },
    { label: 'Replace text', ref: '{{ replace(trigger.name, "old", "new") }}', hint: 'replace(text, search, replacement)' },
    { label: 'Split text', ref: '{{ split(trigger.name, ",") }}', hint: 'split(text, separator)' },
    { label: 'Substring', ref: '{{ substring(trigger.name, 0, 5) }}', hint: 'substring(text, start, end)' },
    { label: 'Concatenate', ref: '{{ concat("Hello ", trigger.name) }}', hint: 'concat(...)' },
    { label: 'Round', ref: '{{ round(1.2345, 2) }}', hint: 'round(number, decimals)' },
    { label: 'Add', ref: '{{ add(trigger.amount, 1) }}', hint: 'add(a, b)' },
    { label: 'Subtract', ref: '{{ subtract(trigger.amount, 1) }}', hint: 'subtract(a, b)' },
    { label: 'Multiply', ref: '{{ multiply(trigger.amount, 2) }}', hint: 'multiply(a, b)' },
    { label: 'Divide', ref: '{{ divide(trigger.amount, 2) }}', hint: 'divide(a, b)' },
    { label: 'Round down', ref: '{{ floor(2.7) }}', hint: 'floor(number)' },
    { label: 'Round up', ref: '{{ ceil(2.1) }}', hint: 'ceil(number)' },
    { label: 'Absolute value', ref: '{{ abs(-5) }}', hint: 'abs(number)' },
    { label: 'Smallest', ref: '{{ min(4, 9, 2) }}', hint: 'min(...)' },
    { label: 'Largest', ref: '{{ max(4, 9, 2) }}', hint: 'max(...)' },
    { label: 'Sum of a list', ref: '{{ sum(nodes.step.amounts) }}', hint: 'sum(list)' },
    { label: 'Current time', ref: '{{ now() }}', hint: 'now() (UTC, ISO format)' },
    { label: 'Format date', ref: '{{ formatDate(now(), "YYYY-MM-DD") }}', hint: 'formatDate(date, format) with YYYY, MM, DD, HH, mm, ss' },
    { label: 'Add days', ref: '{{ addDays(now(), 7) }}', hint: 'addDays(date, days)' },
    { label: 'Days between', ref: '{{ diffDays(now(), trigger.date) }}', hint: 'diffDays(date1, date2)' },
    { label: 'If', ref: '{{ if(trigger.paid, "yes", "no") }}', hint: 'if(condition, whenTrue, whenFalse)' },
    { label: 'First non-empty', ref: '{{ coalesce(trigger.nickname, trigger.name) }}', hint: 'coalesce(...)' },
    { label: 'Length', ref: '{{ length(nodes.step.items) }}', hint: 'length(list or text)' },
    { label: 'Join list', ref: '{{ join(nodes.step.names, ", ") }}', hint: 'join(list, separator)' },
    { label: 'First item', ref: '{{ first(nodes.step.items) }}', hint: 'first(list)' },
    { label: 'Last item', ref: '{{ last(nodes.step.items) }}', hint: 'last(list)' },
  ]
}

export function systemItems(): InsertItem[] {
  return SYSTEM_VALUES.map(value => ({ label: value.label, ref: ref(`system.${value.name}`), hint: value.hint }))
}

export function insertableGroups(
  definition: WorkflowDefinition,
  nodeId: string,
  options: { columnsByStore?: Record<string, string[]>; lastRun?: Record<string, Record<string, unknown>>; variables?: PickerVariable[] } = {},
): InsertGroup[] {
  const columnsByStore = options.columnsByStore ?? {}
  const lastRun = options.lastRun ?? {}
  const groups: InsertGroup[] = []
  const current = definition.nodes.find(node => node.id === nodeId)

  const hasTrigger = definition.nodes.some(node => ['webhook_trigger', 'event_trigger', 'manual_trigger', 'trigger', 'schedule_trigger', 'form_trigger', 'conversation_trigger'].includes(node.type))
  if (hasTrigger) {
    groups.push({
      id: '__trigger',
      title: 'Incoming trigger data',
      items: [
        { label: 'All incoming data', ref: ref('trigger'), hint: 'The full payload that started this workflow.' },
        { label: 'Current social event', ref: ref('trigger.socialEvent'), hint: 'The single normalized mention/message/comment from a polling social trigger.' },
        { label: 'Normalized social events', ref: ref('trigger.socialEvents'), hint: 'Meta webhooks provide a batch; X and Mastodon polling provide one item. Use a Sub Workflow step with Run once per item when each event needs its own AI, approval and reply path.' },
      ],
    })
  }

  const forEach = str(current?.data?.forEach).trim()
  if (current && forEach) {
    const columns = itemColumns(definition, forEach, columnsByStore)
    groups.push({
      id: '__item',
      title: 'This item (the step runs once for each one)',
      items: [
        ...columns.filter(usableColumn).map(name => ({ label: name, ref: ref(`item.value${pathPart(name)}`) })),
        { label: 'The whole item', ref: ref('item') },
        { label: 'Item number (starts at 0)', ref: ref('index') },
        { label: 'Total items', ref: ref('total') },
      ],
    })
  }

  for (const id of upstreamNodeIds(definition, nodeId)) {
    if (!SAFE_STEP_ID.test(id)) continue
    const node = definition.nodes.find(candidate => candidate.id === id)
    if (!node) continue
    const config = getNodeTypeConfig(node.type)
    const title = str(node.data?.label) || config?.label || node.type
    let items: InsertItem[] = []
    if (node.type === 'data_store') {
      items = tableItems(id, node.data ?? {}, columnsByStore[str(node.data?.storeName)] ?? [])
    } else {
      const schema = deriveEdgeSchema({ source: id }, definition)
      items = (schema?.fields ?? []).map(field => ({
        label: field.name,
        ref: ref(`${id}${pathPart(field.name)}`),
        hint: field.description ?? sampleText(field.sample),
      }))
    }
    const real = realValueItems(id, lastRun[id])
    if (real.length > 0) {
      // What the step really returned in the latest run: show it beside the fields we already list, and add the
      // fields the run produced that the step's settings could not predict (for example the body of a web request).
      const byRef = new Map(real.map(item => [item.ref, item]))
      items = items.map(item => byRef.has(item.ref) ? { ...item, hint: byRef.get(item.ref)!.hint } : item)
      const known = new Set(items.map(item => item.ref))
      items = [...items, ...real.filter(item => !known.has(item.ref))]
    }
    if (items.length > 0) groups.push({ id, title, items })
  }
  const variables = variableItems(options.variables ?? [])
  if (variables.length > 0) groups.push({ id: '__variables', title: 'Variables (set in Settings → Variables)', items: variables })
  groups.push({ id: '__system', title: 'Built-in values', items: systemItems() })
  groups.push({ id: '__functions', title: 'Functions (type into a field or insert)', items: functionItems() })
  return groups
}

const MAX_REAL_ITEMS = 40
const MAX_REAL_DEPTH = 2

/** Fields found in one step's real output, with the value they held, ready to insert. Secrets are never listed. */
export function realValueItems(id: string, output: Record<string, unknown> | undefined): InsertItem[] {
  if (!output || typeof output !== 'object' || !SAFE_STEP_ID.test(id)) return []
  const items: InsertItem[] = []
  const walk = (value: unknown, path: string, label: string, depth: number) => {
    if (items.length >= MAX_REAL_ITEMS) return
    if (Array.isArray(value)) {
      items.push({ label, ref: ref(path), hint: `list of ${value.length}${value.length > 0 ? `, first: ${sampleText(value[0]) ?? ''}` : ''}` })
      return
    }
    if (value && typeof value === 'object') {
      if (depth >= MAX_REAL_DEPTH) { items.push({ label, ref: ref(path), hint: 'group of fields' }); return }
      for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
        if (!usableColumn(key)) continue
        walk(child, `${path}${pathPart(key)}`, `${label} ${key}`.trim(), depth + 1)
      }
      return
    }
    if (value === undefined || value === null) return
    items.push({ label, ref: ref(path), hint: sampleText(value) })
  }
  for (const [key, value] of Object.entries(output)) {
    if (!usableColumn(key)) continue
    walk(value, `${id}${pathPart(key)}`, key, 0)
  }
  return items
}

/** Text after inserting `text` into `value`, replacing the selection. Returns the new value and caret. */
export function insertAtCaret(value: string, start: number, end: number, text: string): { value: string; caret: number } {
  const from = Math.max(0, Math.min(start, value.length))
  const to = Math.max(from, Math.min(end, value.length))
  return { value: value.slice(0, from) + text + value.slice(to), caret: from + text.length }
}
