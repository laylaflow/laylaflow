'use client'

import { Fragment, type ReactNode } from 'react'

function renderInline(text: string): ReactNode[] {
  const parts = text.split(/(`[^`]*`|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g)
  return parts.map((part, index) => {
    if (part.startsWith('`') && part.endsWith('`')) return <code key={index} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.9em]">{part.slice(1, -1)}</code>
    if (part.startsWith('**') && part.endsWith('**')) return <strong key={index}>{part.slice(2, -2)}</strong>
    if (part.startsWith('*') && part.endsWith('*')) return <em key={index}>{part.slice(1, -1)}</em>
    const link = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/)
    if (link) {
      const href = link[2].trim()
      const safe = /^(https?:\/\/|mailto:|\/)/i.test(href) && !/^\/\//.test(href)
      return safe ? <a key={index} href={href} className="text-violet-700 underline underline-offset-2" target={/^https?:\/\//i.test(href) ? '_blank' : undefined} rel={/^https?:\/\//i.test(href) ? 'noreferrer' : undefined}>{link[1]}</a> : link[1]
    }
    return <Fragment key={index}>{part}</Fragment>
  })
}

/** Minimal safe Markdown renderer for CMS articles; raw HTML is treated as text. */
export function DocsMarkdown({ content }: { content: string }) {
  const lines = content.replace(/\r\n?/g, '\n').split('\n')
  const blocks: ReactNode[] = []
  let paragraph: string[] = []
  let list: string[] = []
  let listOrdered = false
  let code: string[] | null = null

  const flushParagraph = () => {
    if (paragraph.length) {
      blocks.push(<p key={blocks.length} className="my-3 leading-7">{renderInline(paragraph.join(' '))}</p>)
      paragraph = []
    }
  }
  const flushList = () => {
    if (!list.length) return
    const items = list.map((item, index) => <li key={index} className="ml-5 list-disc py-0.5">{renderInline(item)}</li>)
    blocks.push(listOrdered
      ? <ol key={blocks.length} className="my-3 list-decimal space-y-1 pl-4">{list.map((item, index) => <li key={index} className="list-decimal py-0.5">{renderInline(item)}</li>)}</ol>
      : <ul key={blocks.length} className="my-3 list-disc space-y-1 pl-4">{items}</ul>)
    list = []
  }

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      flushParagraph()
      flushList()
      if (code) {
        blocks.push(<pre key={blocks.length} className="my-4 overflow-x-auto rounded-xl bg-slate-950 p-4 text-sm text-slate-100"><code>{code.join('\n')}</code></pre>)
        code = null
      } else code = []
      continue
    }
    if (code) { code.push(line); continue }
    if (!line.trim()) { flushParagraph(); flushList(); continue }
    const heading = line.match(/^(#{1,4})\s+(.+)$/)
    if (heading) {
      flushParagraph(); flushList()
      const level = heading[1].length
      const className = level === 1 ? 'mt-6 text-2xl font-bold' : level === 2 ? 'mt-5 text-xl font-semibold' : level === 3 ? 'mt-4 text-lg font-semibold' : 'mt-3 font-semibold'
      blocks.push(<div key={blocks.length} className={className}>{renderInline(heading[2])}</div>)
      continue
    }
    if (/^\s*([-*_])\1\1+\s*$/.test(line)) {
      flushParagraph(); flushList()
      blocks.push(<hr key={blocks.length} className="my-5 border-border"/>)
      continue
    }
    const item = line.match(/^\s*(?:[-*+]\s+|(\d+)\.\s+)(.+)$/)
    if (item) {
      flushParagraph()
      const ordered = Boolean(item[1])
      if (list.length && listOrdered !== ordered) flushList()
      listOrdered = ordered
      list.push(item[2])
      continue
    }
    const quote = line.match(/^>\s?(.*)$/)
    if (quote) {
      flushParagraph(); flushList()
      blocks.push(<blockquote key={blocks.length} className="my-3 border-l-2 border-violet-500 pl-4 text-muted-foreground">{renderInline(quote[1])}</blockquote>)
      continue
    }
    flushList()
    paragraph.push(line.trim())
  }
  flushParagraph()
  flushList()
  if (code) blocks.push(<pre key={blocks.length} className="my-4 overflow-x-auto rounded-xl bg-slate-950 p-4 text-sm text-slate-100"><code>{code.join('\n')}</code></pre>)
  return <div className="docs-markdown break-words text-sm">{blocks}</div>
}
