/**
 * Minimal RSS 2.0 / Atom feed reader for the Virtual Office rss_trigger node.
 *
 * Zero dependencies: office feed polling only needs the handful of fields the
 * blueprint passes to the Lead Agent (title, summary, author, image_url,
 * published_at), so a bounded tag-level parse is safer and lighter than a full
 * XML library. Every text field is bounded and sanitized; the feed URL itself
 * is fetched through the SSRF-guarded safeFetch pipeline.
 */

import { safeFetch } from '@/lib/safe-fetch'
import { UnsafeUrlError } from '@/lib/url-safety'

/** Typed feed failure. The office runtime re-throws these as OfficeRuntimeError. */
export class OfficeFeedError extends Error {
  constructor(readonly code: string, message: string, readonly retryable = false) {
    super(message)
    this.name = 'OfficeFeedError'
  }
}

export interface OfficeFeedItem {
  /** Stable identifier used for dedupe: guid (RSS) or id (Atom), falling back to the link. */
  guid: string
  title: string
  link: string
  summary: string
  author: string
  imageUrl: string
  publishedAt: string | null
}

const MAX_FEED_BYTES = 512 * 1024
const MAX_ITEMS = 50
const MAX_FIELD_CHARS = 4000
const FETCH_TIMEOUT_MS = 10_000

/** Strip HTML tags/scripts and collapse whitespace so feeds cannot inject markup downstream. */
function sanitizeText(raw: string, maxLength = MAX_FIELD_CHARS): string {
  const withoutTags = raw
    .replace(/<!\[CDATA\[|\]\]>/g, '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
  const decoded = withoutTags
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_whole, code: string) => {
      const value = Number(code)
      return Number.isInteger(value) && value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : ' '
    })
  return decoded.replace(/\s+/g, ' ').trim().slice(0, maxLength)
}

function firstTag(source: string, tag: string): string | null {
  const match = source.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i'))
  return match ? match[1] : null
}

function attr(source: string, attribute: string): string | null {
  const match = source.match(new RegExp(`${attribute}\\s*=\\s*["']([^"']+)["']`, 'i'))
  return match ? match[1] : null
}

function parseDate(raw: string | null): string | null {
  if (!raw) return null
  const parsed = new Date(sanitizeText(raw, 80))
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString()
}

function parseItemBlock(block: string): OfficeFeedItem | null {
  const title = sanitizeText(firstTag(block, 'title') ?? '')
  const link = sanitizeText(firstTag(block, 'link') ?? attr(firstTag(block, 'link') && /<link[^>]*href=/i.test(block) ? firstTag(block, 'link') || '' : '', 'href') ?? '', 2000)
  const atomLinkMatch = block.match(/<link[^>]*rel=["']alternate["'][^>]*href=["']([^"']+)["']/i)
    || block.match(/<link[^>]*href=["']([^"']+)["']/i)
  const resolvedLink = sanitizeText(link || (atomLinkMatch ? atomLinkMatch[1] : ''), 2000)
  const guid = sanitizeText(firstTag(block, 'guid') ?? firstTag(block, 'id') ?? resolvedLink, 2000)
  if (!guid || (!title && !resolvedLink)) return null
  const content = firstTag(block, 'content:encoded') ?? firstTag(block, 'content') ?? firstTag(block, 'description') ?? firstTag(block, 'summary') ?? ''
  const summary = sanitizeText(content)
  const authorRaw = firstTag(block, 'author') ?? firstTag(block, 'dc:creator') ?? ''
  const authorName = firstTag(authorRaw, 'name') ?? authorRaw
  const imageRaw = firstTag(block, 'media:content') ?? firstTag(block, 'enclosure') ?? ''
  const imageUrl = sanitizeText(attr(imageRaw, 'url') ?? '', 2000)
  return {
    guid,
    title: title || resolvedLink.slice(0, 200),
    link: resolvedLink,
    summary,
    author: sanitizeText(authorName, 200),
    imageUrl,
    publishedAt: parseDate(firstTag(block, 'pubDate') ?? firstTag(block, 'published') ?? firstTag(block, 'updated') ?? null),
  }
}

/** Parse RSS 2.0 or Atom XML into bounded, sanitized feed items. */
export function parseFeedXml(xml: string): OfficeFeedItem[] {
  const blocks: string[] = []
  const rssItems = xml.match(/<item(?:\s[^>]*)?>[\s\S]*?<\/item>/gi) || []
  const atomEntries = xml.match(/<entry(?:\s[^>]*)?>[\s\S]*?<\/entry>/gi) || []
  blocks.push(...rssItems, ...atomEntries)
  const items: OfficeFeedItem[] = []
  const seenGuids = new Set<string>()
  for (const block of blocks) {
    const item = parseItemBlock(block)
    if (!item || seenGuids.has(item.guid)) continue
    seenGuids.add(item.guid)
    items.push(item)
    if (items.length >= MAX_ITEMS) break
  }
  return items
}

/**
 * Fetch and parse a feed. HTTPS only (safeFetch enforces the URL-safety
 * policy); the body is read with a hard byte cap so a hostile feed cannot
 * exhaust worker memory.
 */
export async function fetchOfficeFeedItems(feedUrl: string, signal: AbortSignal): Promise<OfficeFeedItem[]> {
  const trimmed = feedUrl.trim()
  if (!/^https:\/\//i.test(trimmed)) {
    throw new OfficeFeedError('OFFICE_RSS_URL_INVALID', 'RSS feed URLs must use HTTPS')
  }
  if (trimmed.length > 2000) {
    throw new OfficeFeedError('OFFICE_RSS_URL_INVALID', 'RSS feed URL is too long')
  }
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(new Error('OFFICE_RSS_TIMEOUT')), FETCH_TIMEOUT_MS)
  const onOuterAbort = () => controller.abort(new Error('OFFICE_RSS_CANCELLED'))
  signal.addEventListener('abort', onOuterAbort, { once: true })
  try {
    let response: Response
    try {
      response = await safeFetch(trimmed, {
        method: 'GET',
        headers: { accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.8' },
        signal: controller.signal,
        redirect: 'error',
      })
    } catch (error) {
      if (error instanceof UnsafeUrlError) {
        throw new OfficeFeedError('OFFICE_RSS_URL_UNSAFE', 'RSS feed URLs must point to a public HTTPS host')
      }
      throw new OfficeFeedError('OFFICE_RSS_FETCH_FAILED', 'Could not reach the RSS feed', true)
    }
    if (!response.ok) {
      throw new OfficeFeedError('OFFICE_RSS_STATUS', `RSS feed responded with HTTP ${response.status}`, false)
    }
    const reader = response.body?.getReader()
    if (!reader) return []
    const chunks: Uint8Array[] = []
    let total = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_FEED_BYTES) {
        await reader.cancel('feed_too_large')
        throw new OfficeFeedError('OFFICE_RSS_TOO_LARGE', 'RSS feed exceeded the 512 KiB office limit')
      }
      chunks.push(value)
    }
    const bytes = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
    const xml = new TextDecoder().decode(bytes)
    const items = parseFeedXml(xml)
    if (items.length === 0) {
      throw new OfficeFeedError('OFFICE_RSS_PARSE_EMPTY', 'The RSS feed contained no readable items', true)
    }
    return items
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', onOuterAbort)
  }
}

/** Stable per-item hash used in idempotency keys and the seen-item ledger. */
export function feedItemDedupeKey(item: OfficeFeedItem): string {
  return item.guid
}
