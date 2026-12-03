import { ConvertError, addToDate, checkTimeZone, diffDates, formatDate, hashText, hmacText, jsonToXml, signaturesMatch, startOfPeriod, toDate, xmlToJson } from '@/lib/data-convert'
import type { NodeExecutor, NodeExecutorOutput } from './node-executors/types'

export const CONVERT_OPERATIONS = ['hash', 'hmac', 'xml_to_json', 'json_to_xml', 'date_format', 'date_add', 'date_diff', 'date_start_of'] as const
type Operation = typeof CONVERT_OPERATIONS[number]

const text = (value: unknown): string => (typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value))

/** Accept a value or JSON text of one (an exact {{...}} reference arrives as the value itself). */
function readJson(value: unknown): unknown {
  if (typeof value !== 'string') return value
  const trimmed = value.trim()
  if (!trimmed) throw new ConvertError('VALUE_REQUIRED', 'There is no data to convert')
  try { return JSON.parse(trimmed) } catch { throw new ConvertError('JSON_INVALID', 'The data is not valid JSON') }
}

/**
 * Data Tools: small, pure conversions that never touch the network. Hash text, read or write XML,
 * and do date maths in any time zone. Pure, so it is safe to run again after a failure.
 */
export const convertExecutor: NodeExecutor = {
  type: 'convert',

  async execute(input): Promise<NodeExecutorOutput> {
    const startedAt = Date.now()
    const data = input.node?.data ?? {}
    const operation = data.operation as Operation
    const done = (output: Record<string, unknown>): NodeExecutorOutput => ({ output, durationMs: Date.now() - startedAt })
    if (!(CONVERT_OPERATIONS as readonly string[]).includes(operation)) {
      return { output: {}, error: { message: `Choose what this step does: ${CONVERT_OPERATIONS.join(', ')}.`, code: 'OPERATION_REQUIRED', retryable: false }, durationMs: 0 }
    }
    try {
      switch (operation) {
        case 'hash': {
          const algorithm = String(data.algorithm || 'sha256'); const encoding = String(data.encoding || 'hex')
          return done({ hash: hashText(data.value, algorithm, encoding), algorithm, encoding })
        }
        case 'hmac': {
          const algorithm = String(data.algorithm || 'sha256'); const encoding = String(data.encoding || 'hex')
          const signature = hmacText(data.value, data.key, algorithm, encoding)
          const out: Record<string, unknown> = { signature, algorithm, encoding }
          if (typeof data.expected === 'string' && data.expected.trim()) out.valid = signaturesMatch(signature, data.expected, encoding)
          return done(out)
        }
        case 'xml_to_json': {
          const value = xmlToJson(data.value)
          return done({ value, root: Object.keys(value)[0] })
        }
        case 'json_to_xml': {
          const xml = jsonToXml(readJson(data.value), String(data.rootName || 'root').trim() || 'root', { declaration: data.declaration === true })
          return done({ xml })
        }
        case 'date_format': {
          const zone = checkTimeZone(data.timeZone)
          const date = toDate(data.value)
          return done({ formatted: formatDate(date, data.pattern, zone), iso: date.toISOString(), timestamp: date.getTime(), timeZone: zone })
        }
        case 'date_add': {
          const zone = checkTimeZone(data.timeZone)
          const date = addToDate(data.value, data.amount, data.unit)
          return done({ iso: date.toISOString(), timestamp: date.getTime(), formatted: formatDate(date, data.pattern, zone), timeZone: zone })
        }
        case 'date_diff':
          return done({ value: diffDates(data.value, data.to, data.unit), unit: String(data.unit) })
        case 'date_start_of': {
          const zone = checkTimeZone(data.timeZone)
          const date = startOfPeriod(data.value, data.period, zone)
          return done({ iso: date.toISOString(), timestamp: date.getTime(), formatted: formatDate(date, data.pattern, zone), timeZone: zone })
        }
      }
    } catch (error) {
      if (error instanceof ConvertError) return { output: {}, error: { message: error.message, code: `CONVERT_${error.code}`, retryable: false }, durationMs: Date.now() - startedAt }
      return { output: {}, error: { message: text(error instanceof Error ? error.message : 'The conversion failed'), code: 'CONVERT_FAILED', retryable: false }, durationMs: Date.now() - startedAt }
    }
  },
}
