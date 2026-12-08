/**
 * Content the builder-ecosystem pages share: the open bounty list and creator
 * attribution for community templates. Editing this file updates the
 * /templates bounty section, the /builders page and the footer at once.
 *
 * Rewards are display copy, not contracts; the exact split for each bounty is
 * agreed with the builder when the bounty is claimed.
 */

export interface OpenBounty {
  id: string
  title: string
  description: string
  /** What the builder gets, already worded for display. */
  reward: string
  /** 'claimed' bounties stay listed for social proof; only 'open' ones are claimable. */
  status: 'open' | 'claimed'
}

export const OPEN_BOUNTIES: OpenBounty[] = [
  {
    id: 'mcp-shopify-orders',
    title: 'Shopify MCP connector',
    description: 'Expose orders, products and fulfilments to AI agents through a managed MCP server with scoped tool grants and approval gates.',
    reward: '$400 flat, or 30% revenue share for 12 months',
    status: 'open',
  },
  {
    id: 'pack-invoice-reconciliation',
    title: 'Invoice reconciliation template pack',
    description: 'A paid workflow template pack: inbox intake, AI extraction, match against the ledger, human approval, then export to your spreadsheet.',
    reward: '50% revenue share for the first 12 months',
    status: 'open',
  },
  {
    id: 'desk-support-triage',
    title: 'AI employee desk pack: support triage',
    description: 'A Virtual Office desk pack that triages inbound support mail, drafts replies and escalates anything risky to a human at their desk.',
    reward: '40% revenue share while listed',
    status: 'open',
  },
  {
    id: 'mcp-notion-docs',
    title: 'Notion MCP connector',
    description: 'Let agents read and update Notion databases through approval-gated MCP tools, with per-database tool grants.',
    reward: '$250 flat, or 25% revenue share for 12 months',
    status: 'claimed',
  },
]

/**
 * Public credit for community-built templates, keyed by template catalog id.
 * Add an entry here when a community template is accepted and the
 * "Built by" badge renders on its card automatically.
 */
export const TEMPLATE_CREATORS: Record<string, string> = {
  'spec-approval-pipeline': 'LaylaFlow Studio',
}

/** The two earn paths, worded once and reused on /builders and the footer banner. */
export const EARN_PATHS = {
  revenueShare: {
    title: 'Revenue share on paid templates and AI employee desks',
    body: 'Publish paid workflow template packs or AI employee desk packs to the marketplace. Every paid install pays you a revenue share, paid monthly, for as long as the listing stays up.',
  },
  bounties: {
    title: 'Paid bounties for integrations and MCP connectors',
    body: 'Build a custom app integration or an MCP connector the platform is missing. Take a flat bounty, or a revenue share on the connector while it is listed.',
  },
} as const
