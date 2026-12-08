/**
 * Pure helpers behind the Data Tools step: hashing, XML to and from JSON, and date maths with time zones.
 * No network, no files, no eval. XML is read by a small parser that refuses DOCTYPE and entity
 * declarations, so "billion laughs" and external-entity files cannot be used against us.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

export class ConvertError extends Error {
  constructor(public readonly code: string, message: string) { super(message) }
}

// ───────────────────────── hashing ─────────────────────────

export const HASH_ALGORITHMS = ['sha256', 'sha512', 'sha1', 'md5'] as const
export const HASH_ENCODINGS = ['hex', 'base64', 'base64url'] as const
const HASH_INPUT_MAX_CHARS = 5_000_000

/** Fingerprint of some text (or of a value, written as JSON). Not for passwords: use credentials for secrets. */
export function hashText(value: unknown, algorithm: string = 'sha256', encoding: string = 'hex'): string {
  if (!(HASH_ALGORITHMS as readonly string[]).includes(algorithm)) throw new ConvertError('ALGORITHM_INVALID', `Pick one of: ${HASH_ALGORITHMS.join(', ')}`)
  if (!(HASH_ENCODINGS as readonly string[]).includes(encoding)) throw new ConvertError('ENCODING_INVALID', `Pick one of: ${HASH_ENCODINGS.join(', ')}`)
  const text = typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value)
  if (text.length > HASH_INPUT_MAX_CHARS) throw new ConvertError('TOO_LARGE', 'That is too much text to fingerprint (5 million characters at most)')
  return createHash(algorithm).update(text, 'utf8').digest(encoding as 'hex' | 'base64' | 'base64url')
}

/** Keyed signature (HMAC) of some text, e.g. to sign a request or check a webhook. */
export function hmacText(value: unknown, key: unknown, algorithm: string = 'sha256', encoding: string = 'hex'): string {
  if (!['sha256', 'sha512', 'sha1'].includes(algorithm)) throw new ConvertError('ALGORITHM_INVALID', 'Pick one of: sha256, sha512, sha1')
  if (!(HASH_ENCODINGS as readonly string[]).includes(encoding)) throw new ConvertError('ENCODING_INVALID', `Pick one of: ${HASH_ENCODINGS.join(', ')}`)
  const secret = typeof key === 'string' ? key : ''
  if (!secret) throw new ConvertError('KEY_REQUIRED', 'The secret key is empty. Pass it in from an earlier step.')
  const text = typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value)
  if (text.length > HASH_INPUT_MAX_CHARS) throw new ConvertError('TOO_LARGE', 'That is too much text to sign (5 million characters at most)')
  return createHmac(algorithm, secret).update(text, 'utf8').digest(encoding as 'hex' | 'base64' | 'base64url')
}

/** Compare two signatures without leaking where they differ. Hex is compared case-insensitively. */
export function signaturesMatch(expected: string, given: unknown, encoding: string = 'hex'): boolean {
  if (typeof given !== 'string') return false
  const clean = (v: string) => (encoding === 'hex' ? v.trim().toLowerCase().replace(/^sha(256|512|1)=/, '') : v.trim())
  const a = Buffer.from(clean(expected)); const b = Buffer.from(clean(given))
  return a.length === b.length && timingSafeEqual(a, b)
}

// ───────────────────────── XML ─────────────────────────

const XML_MAX_CHARS = 1_000_000
const XML_MAX_DEPTH = 50
const XML_MAX_NODES = 20_000
const XML_NAME = /^[A-Za-z_][A-Za-z0-9_.:-]*$/
const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[A-Za-z]+);/g, (whole, body: string) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
      if (!Number.isInteger(code) || code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) throw new ConvertError('XML_INVALID', 'The XML has an invalid character reference')
      return String.fromCodePoint(code)
    }
    if (body in ENTITIES) return ENTITIES[body]
    throw new ConvertError('XML_INVALID', `The XML uses an entity (&${body};) that is not allowed`)
  })
}

interface XmlElement { name: string; attributes: Record<string, string>; children: XmlElement[]; text: string[] }

function parseXmlTree(source: string): XmlElement {
  if (source.length > XML_MAX_CHARS) throw new ConvertError('TOO_LARGE', 'The XML is too large (1 million characters at most)')
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new ConvertError('XML_DOCTYPE', 'XML with a DOCTYPE or entity declaration is not accepted')
  const root: XmlElement = { name: '#document', attributes: {}, children: [], text: [] }
  const stack: XmlElement[] = [root]
  let nodes = 0
  let index = 0
  while (index < source.length) {
    const open = source.indexOf('<', index)
    const current = stack[stack.length - 1]
    if (open === -1) { current.text.push(decodeEntities(source.slice(index))); break }
    if (open > index) current.text.push(decodeEntities(source.slice(index, open)))
    if (source.startsWith('<!--', open)) {
      const end = source.indexOf('-->', open + 4)
      if (end === -1) throw new ConvertError('XML_INVALID', 'The XML has a comment that never ends')
      index = end + 3; continue
    }
    if (source.startsWith('<![CDATA[', open)) {
      const end = source.indexOf(']]>', open + 9)
      if (end === -1) throw new ConvertError('XML_INVALID', 'The XML has a CDATA section that never ends')
      current.text.push(source.slice(open + 9, end)); index = end + 3; continue
    }
    if (source.startsWith('<?', open)) {
      const end = source.indexOf('?>', open + 2)
      if (end === -1) throw new ConvertError('XML_INVALID', 'The XML has an instruction that never ends')
      index = end + 2; continue
    }
    const close = source.indexOf('>', open + 1)
    if (close === -1) throw new ConvertError('XML_INVALID', 'The XML has a tag that never ends')
    const inside = source.slice(open + 1, close)
    index = close + 1
    if (inside.startsWith('/')) {
      const name = inside.slice(1).trim()
      if (stack.length < 2 || stack[stack.length - 1].name !== name) throw new ConvertError('XML_INVALID', `The XML closes <${name}> where it was not open`)
      stack.pop(); continue
    }
    const selfClosing = inside.endsWith('/')
    const body = selfClosing ? inside.slice(0, -1) : inside
    const head = /^([^\s/>]+)/.exec(body)
    if (!head || !XML_NAME.test(head[1])) throw new ConvertError('XML_INVALID', 'The XML has a tag with an invalid name')
    if (++nodes > XML_MAX_NODES) throw new ConvertError('TOO_LARGE', `The XML has too many elements (${XML_MAX_NODES} at most)`)
    const element: XmlElement = { name: head[1], attributes: {}, children: [], text: [] }
    const attributeText = body.slice(head[1].length)
    const attribute = /\s+([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y
    let at = 0
    while (at < attributeText.length) {
      if (/^\s*$/.test(attributeText.slice(at))) break
      attribute.lastIndex = at
      const match = attribute.exec(attributeText)
      if (!match || !XML_NAME.test(match[1])) throw new ConvertError('XML_INVALID', `The XML has a malformed attribute on <${element.name}>`)
      if (Object.prototype.hasOwnProperty.call(element.attributes, match[1])) throw new ConvertError('XML_INVALID', `The XML repeats the attribute "${match[1]}" on <${element.name}>`)
      element.attributes[match[1]] = decodeEntities(match[2] ?? match[3] ?? '')
      at = attribute.lastIndex
    }
    current.children.push(element)
    if (!selfClosing) {
      if (stack.length > XML_MAX_DEPTH) throw new ConvertError('TOO_LARGE', `The XML is nested too deeply (${XML_MAX_DEPTH} levels at most)`)
      stack.push(element)
    }
  }
  if (stack.length > 1) throw new ConvertError('XML_INVALID', `The XML is missing </${stack[stack.length - 1].name}>`)
  if (root.children.length !== 1) throw new ConvertError('XML_INVALID', root.children.length === 0 ? 'There is no XML element to read' : 'XML must have one outer element')
  return root.children[0]
}

function elementToValue(element: XmlElement): unknown {
  const text = element.text.join('').trim()
  const hasAttributes = Object.keys(element.attributes).length > 0
  if (!hasAttributes && element.children.length === 0) return text
  const out: Record<string, unknown> = Object.create(null)
  for (const [name, value] of Object.entries(element.attributes)) out[`@${name}`] = value
  for (const child of element.children) {
    if (child.name === '__proto__' || child.name === 'constructor' || child.name === 'prototype') continue
    const value = elementToValue(child)
    if (child.name in out) {
      const existing = out[child.name]
      out[child.name] = Array.isArray(existing) ? [...existing, value] : [existing, value]
    } else out[child.name] = value
  }
  if (text) out['#text'] = text
  return { ...out }
}

/**
 * Read XML into JSON. Attributes become "@name", text next to attributes or children becomes "#text",
 * and repeated elements become a list. The result is { <outer element name>: value }.
 */
export function xmlToJson(source: unknown): Record<string, unknown> {
  if (typeof source !== 'string' || !source.trim()) throw new ConvertError('XML_EMPTY', 'There is no XML to read')
  const tree = parseXmlTree(source.replace(/^﻿/, ''))
  return { [tree.name]: elementToValue(tree) }
}

function escapeXml(text: string, attribute: boolean): string {
  const escaped = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  // eslint-disable-next-line no-control-regex
  const clean = escaped.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
  return attribute ? clean.replace(/"/g, '&quot;').replace(/\n/g, '&#10;').replace(/\r/g, '&#13;').replace(/\t/g, '&#9;') : clean
}

function scalarText(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  throw new ConvertError('XML_VALUE_INVALID', 'Only text, numbers and true/false can go inside an XML element')
}

function elementToXml(name: string, value: unknown, depth: number, out: string[]): void {
  if (depth > XML_MAX_DEPTH) throw new ConvertError('TOO_LARGE', `The data is nested too deeply for XML (${XML_MAX_DEPTH} levels at most)`)
  if (!XML_NAME.test(name)) throw new ConvertError('XML_NAME_INVALID', `"${name}" cannot be an XML element name. Use letters, numbers, dots, dashes and underscores, starting with a letter.`)
  if (Array.isArray(value)) { for (const item of value) elementToXml(name, item, depth, out); return }
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    const attributes: string[] = []
    const children: Array<[string, unknown]> = []
    let text = ''
    for (const [key, item] of Object.entries(record)) {
      if (key === '#text') text = scalarText(item)
      else if (key.startsWith('@')) {
        const attributeName = key.slice(1)
        if (!XML_NAME.test(attributeName)) throw new ConvertError('XML_NAME_INVALID', `"${attributeName}" cannot be an XML attribute name`)
        attributes.push(` ${attributeName}="${escapeXml(scalarText(item), true)}"`)
      } else children.push([key, item])
    }
    if (children.length === 0 && !text) { out.push(`<${name}${attributes.join('')}/>`); return }
    out.push(`<${name}${attributes.join('')}>`)
    if (text) out.push(escapeXml(text, false))
    for (const [key, item] of children) elementToXml(key, item, depth + 1, out)
    out.push(`</${name}>`)
    return
  }
  const text = scalarText(value)
  out.push(text === '' ? `<${name}/>` : `<${name}>${escapeXml(text, false)}</${name}>`)
}

/** Write JSON as XML. "@name" keys are attributes, "#text" is the element's text, lists repeat the element. */
export function jsonToXml(value: unknown, rootName: string = 'root', options: { declaration?: boolean } = {}): string {
  const out: string[] = []
  if (options.declaration) out.push('<?xml version="1.0" encoding="UTF-8"?>')
  // An object with exactly one key that is not a list can already name its own root.
  const record = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
  const keys = record ? Object.keys(record) : []
  if (record && keys.length === 1 && !keys[0].startsWith('@') && keys[0] !== '#text' && !Array.isArray(record[keys[0]]) && (rootName === '' || rootName === 'root')) elementToXml(keys[0], record[keys[0]], 0, out)
  else elementToXml(rootName || 'root', value, 0, out)
  const xml = out.join('')
  if (xml.length > XML_MAX_CHARS * 2) throw new ConvertError('TOO_LARGE', 'The XML would be too large')
  return xml
}

// ───────────────────────── dates ─────────────────────────

export const DATE_UNITS = ['seconds', 'minutes', 'hours', 'days', 'weeks', 'months', 'years'] as const
export type DateUnit = typeof DATE_UNITS[number]
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

/** A date from ISO/RFC text, epoch milliseconds, or epoch seconds (numbers under 100 billion). */
export function toDate(value: unknown): Date {
  let time: number
  if (value instanceof Date) time = value.getTime()
  else if (typeof value === 'number') time = Math.abs(value) < 1e11 ? value * 1000 : value
  else if (typeof value === 'string' && /^\s*-?\d{1,13}\s*$/.test(value)) { const n = Number(value); time = Math.abs(n) < 1e11 ? n * 1000 : n }
  else if (typeof value === 'string' && value.trim()) time = Date.parse(value.trim())
  else throw new ConvertError('DATE_INVALID', 'Enter a date, like 2025-03-01 or 2025-03-01T10:00:00Z')
  const date = new Date(time)
  if (!Number.isFinite(date.getTime())) throw new ConvertError('DATE_INVALID', 'That is not a date this step can read. Use a form like 2025-03-01 or 2025-03-01T10:00:00Z')
  return date
}

export function checkTimeZone(zone: unknown): string {
  const name = typeof zone === 'string' && zone.trim() ? zone.trim() : 'UTC'
  try { new Intl.DateTimeFormat('en-US', { timeZone: name }); return name } catch { throw new ConvertError('TIMEZONE_INVALID', `"${name}" is not a time zone. Use a name like Africa/Lagos or America/New_York, or UTC.`) }
}

export function addToDate(value: unknown, amount: unknown, unit: unknown): Date {
  const date = toDate(value)
  const n = Number(amount)
  if (!Number.isFinite(n) || !Number.isInteger(n) && (unit === 'months' || unit === 'years')) throw new ConvertError('AMOUNT_INVALID', 'The amount must be a number (a whole number for months and years)')
  if (!(DATE_UNITS as readonly string[]).includes(String(unit))) throw new ConvertError('UNIT_INVALID', `The unit must be one of: ${DATE_UNITS.join(', ')}`)
  const result = new Date(date.getTime())
  const fixed: Partial<Record<DateUnit, number>> = { seconds: 1000, minutes: 60_000, hours: 3_600_000, days: 86_400_000, weeks: 604_800_000 }
  const step = fixed[unit as DateUnit]
  if (step) result.setTime(result.getTime() + n * step)
  else {
    // Calendar months: Jan 31 + 1 month is Feb 28/29, never Mar 3.
    const months = unit === 'years' ? n * 12 : n
    const day = result.getUTCDate()
    result.setUTCDate(1)
    result.setUTCMonth(result.getUTCMonth() + months)
    const last = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate()
    result.setUTCDate(Math.min(day, last))
  }
  if (!Number.isFinite(result.getTime())) throw new ConvertError('DATE_INVALID', 'That date is out of range')
  return result
}

/** Whole units from `from` to `to`, counting toward zero. Negative when `to` is earlier. */
export function diffDates(from: unknown, to: unknown, unit: unknown): number {
  const a = toDate(from); const b = toDate(to)
  if (!(DATE_UNITS as readonly string[]).includes(String(unit))) throw new ConvertError('UNIT_INVALID', `The unit must be one of: ${DATE_UNITS.join(', ')}`)
  const fixed: Partial<Record<DateUnit, number>> = { seconds: 1000, minutes: 60_000, hours: 3_600_000, days: 86_400_000, weeks: 604_800_000 }
  const step = fixed[unit as DateUnit]
  if (step) return Math.trunc((b.getTime() - a.getTime()) / step)
  const sign = b.getTime() >= a.getTime() ? 1 : -1
  const [early, late] = sign === 1 ? [a, b] : [b, a]
  let months = (late.getUTCFullYear() - early.getUTCFullYear()) * 12 + (late.getUTCMonth() - early.getUTCMonth())
  const anchor = addToDate(early, months, 'months')
  if (anchor.getTime() > late.getTime()) months -= 1
  return sign * (unit === 'years' ? Math.trunc(months / 12) : months)
}

interface LocalParts { year: number; month: number; day: number; hour: number; minute: number; second: number; weekday: number; offsetMinutes: number }

function localParts(date: Date, zone: string): LocalParts {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short' }).formatToParts(date)
  const get = (type: string) => parts.find(part => part.type === type)?.value ?? ''
  const year = Number(get('year')); const month = Number(get('month')); const day = Number(get('day'))
  const hour = Number(get('hour')) % 24; const minute = Number(get('minute')); const second = Number(get('second'))
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'))
  const asUtc = Date.UTC(year, month - 1, day, hour, minute, second)
  const offsetMinutes = Math.round((asUtc - Math.floor(date.getTime() / 1000) * 1000) / 60_000)
  return { year, month, day, hour, minute, second, weekday, offsetMinutes }
}

const pad = (n: number, width = 2) => String(Math.abs(n)).padStart(width, '0')

/**
 * Write a date in a time zone. Letters: yyyy yy MMMM MMM MM M dd d EEEE EEE HH H hh h mm ss SSS a XXX (offset like +01:00);
 * text in single quotes is kept as written, e.g. yyyy-MM-dd'T'HH:mm:ssXXX.
 */
export function formatDate(value: unknown, pattern: unknown, zone: unknown = 'UTC'): string {
  const date = toDate(value)
  const timeZone = checkTimeZone(zone)
  const text = typeof pattern === 'string' && pattern ? pattern : "yyyy-MM-dd'T'HH:mm:ssXXX"
  if (text.length > 100) throw new ConvertError('PATTERN_INVALID', 'The date pattern is too long')
  const p = localParts(date, timeZone)
  const millis = ((date.getTime() % 1000) + 1000) % 1000
  const offset = `${p.offsetMinutes < 0 ? '-' : '+'}${pad(Math.trunc(Math.abs(p.offsetMinutes) / 60))}:${pad(Math.abs(p.offsetMinutes) % 60)}`
  const tokens: Record<string, string> = {
    yyyy: pad(p.year, 4), yy: pad(p.year % 100), MMMM: MONTHS[p.month - 1], MMM: MONTHS[p.month - 1].slice(0, 3), MM: pad(p.month), M: String(p.month),
    dd: pad(p.day), d: String(p.day), EEEE: WEEKDAYS[p.weekday], EEE: WEEKDAYS[p.weekday].slice(0, 3),
    HH: pad(p.hour), H: String(p.hour), hh: pad(p.hour % 12 === 0 ? 12 : p.hour % 12), h: String(p.hour % 12 === 0 ? 12 : p.hour % 12),
    mm: pad(p.minute), ss: pad(p.second), SSS: pad(millis, 3), a: p.hour < 12 ? 'AM' : 'PM', XXX: offset === '+00:00' && timeZone === 'UTC' ? 'Z' : offset,
  }
  let out = ''
  for (let i = 0; i < text.length;) {
    if (text[i] === "'") {
      const end = text.indexOf("'", i + 1)
      if (end === -1) throw new ConvertError('PATTERN_INVALID', 'The date pattern has a quote that never closes')
      out += end === i + 1 ? "'" : text.slice(i + 1, end); i = end + 1; continue
    }
    const token = ['yyyy', 'MMMM', 'EEEE', 'SSS', 'XXX', 'MMM', 'EEE', 'yy', 'MM', 'dd', 'HH', 'hh', 'mm', 'ss', 'M', 'd', 'H', 'h', 'a'].find(candidate => text.startsWith(candidate, i))
    if (token) { out += tokens[token]; i += token.length } else { out += text[i]; i++ }
  }
  return out
}

/** The first moment of the local day/week (Monday)/month/year around `value`, in a time zone. */
export function startOfPeriod(value: unknown, period: unknown, zone: unknown = 'UTC'): Date {
  const date = toDate(value)
  const timeZone = checkTimeZone(zone)
  if (!['day', 'week', 'month', 'year'].includes(String(period))) throw new ConvertError('PERIOD_INVALID', 'The period must be day, week, month or year')
  const p = localParts(date, timeZone)
  let year = p.year; let month = p.month; let day = p.day
  if (period === 'week') { const back = (p.weekday + 6) % 7; const shifted = new Date(Date.UTC(year, month - 1, day - back)); year = shifted.getUTCFullYear(); month = shifted.getUTCMonth() + 1; day = shifted.getUTCDate() }
  if (period === 'month') day = 1
  if (period === 'year') { month = 1; day = 1 }
  // Local midnight as UTC, then correct by the zone's offset at that moment (twice, for zones that change offset that day).
  const wall = Date.UTC(year, month - 1, day, 0, 0, 0)
  let guess = wall - localParts(new Date(wall), timeZone).offsetMinutes * 60_000
  guess = wall - localParts(new Date(guess), timeZone).offsetMinutes * 60_000
  return new Date(guess)
}
