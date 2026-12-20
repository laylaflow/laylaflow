import type { Metadata } from 'next'
import { SitePage } from '@/components/site/site-chrome'
import { ProductDocsPortal } from '@/components/docs/product-docs-portal'

export const metadata: Metadata = {
  title: 'LaylaFlow Documentation',
  description: 'Official LaylaFlow product guides, setup, workflows, AI agents, MCP, Virtual Office, integrations, policies and developer references.',
}

export default function DocsPage() {
  return <SitePage><main className="mx-auto max-w-7xl px-4 py-10 sm:px-6 lg:px-8"><ProductDocsPortal /></main></SitePage>
}
