/**
 * Connector host-field safety — credential fields (shop, site, account, dc, subdomain, store URL)
 * are spliced into request URLs, so a value that names another host must be refused instead of
 * receiving the provider credential. Pure validators plus the connectors' own request URLs.
 */

import { afterEach, describe, expect, it } from 'bun:test'
import {
  mailchimpDataCenter,
  publicHttpsBaseUrl,
  validateConnectorHostFields,
  vendorHost,
  vendorSubdomain,
} from '@/services/connectors/host-safety'
import { setPublicHostFetchForTest } from '@/services/connectors/http-client'
import shopifyConnector from '@/services/connectors/shopify'
import jiraConnector from '@/services/connectors/jira'
import mailchimpConnector from '@/services/connectors/mailchimp'
import activecampaignConnector from '@/services/connectors/activecampaign'
import bamboohrConnector from '@/services/connectors/bamboohr'
import woocommerceConnector from '@/services/connectors/woocommerce'
import gitlabConnector from '@/services/connectors/gitlab'
import { gitlabEventTriggerProvider } from '@/services/event-triggers/providers/gitlab'
import type { ConnectorContext } from '@/services/connectors/types'

const originalFetch = globalThis.fetch
afterEach(() => {
  globalThis.fetch = originalFetch
  setPublicHostFetchForTest(null)
})

function ctx(auth: Record<string, unknown>): ConnectorContext {
  return { auth: { type: 'api_key' as const, ...auth } as ConnectorContext['auth'], env: {} }
}

/** Replaces fetch (and the pinned transport) with a recorder; any call at all is a failure for the "refused" cases. */
function recordFetch(): string[] {
  const urls: string[] = []
  const fake = (async (input: RequestInfo | URL) => {
    urls.push(String(input))
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  globalThis.fetch = fake
  setPublicHostFetchForTest((url, init) => fake(url, init))
  return urls
}

const HOSTILE = [
  '169.254.169.254',
  '127.0.0.1',
  'evil.com',
  'acme.evil.com',
  'evil.com#',
  'evil.com/',
  'user@evil.com',
  'acme.myshopify.com.evil.com',
  'acme.atlassian.net.evil.com',
  'a b',
  '..',
  'acme:8080',
  '[::1]',
]

describe('vendorSubdomain', () => {
  it('accepts a single DNS label and lowercases it', () => {
    expect(vendorSubdomain('acme')).toBe('acme')
    expect(vendorSubdomain(' Acme-Corp1 ')).toBe('acme-corp1')
  })
  it('rejects anything that is not exactly one label', () => {
    for (const bad of [...HOSTILE, '', '-acme', 'acme-', 'a'.repeat(64), undefined, null]) {
      expect(vendorSubdomain(bad)).toBe('')
    }
  })
})

describe('vendorHost', () => {
  it('a lone label such as "localhost" can only ever resolve under the vendor domain', () => {
    expect(vendorHost('localhost', '.myshopify.com')).toBe('localhost.myshopify.com')
  })
  it('expands a bare label and accepts the vendor suffix with scheme and trailing slash', () => {
    expect(vendorHost('acme', '.myshopify.com')).toBe('acme.myshopify.com')
    expect(vendorHost('https://Acme.myshopify.com/', '.myshopify.com')).toBe('acme.myshopify.com')
    expect(vendorHost('acme', '.atlassian.net')).toBe('acme.atlassian.net')
    expect(vendorHost('acme.atlassian.net', '.atlassian.net')).toBe('acme.atlassian.net')
  })
  it('rejects IPs, other domains, extra labels, userinfo, ports and paths', () => {
    for (const bad of HOSTILE) {
      expect(vendorHost(bad, '.myshopify.com')).toBe('')
      expect(vendorHost(bad, '.atlassian.net')).toBe('')
    }
    expect(vendorHost('a.b.myshopify.com', '.myshopify.com')).toBe('')
    expect(vendorHost('acme.atlassian.net', '.myshopify.com')).toBe('')
  })
})

describe('mailchimpDataCenter', () => {
  it('accepts us-style data centers only', () => {
    expect(mailchimpDataCenter('us21')).toBe('us21')
    expect(mailchimpDataCenter('US6')).toBe('us6')
    for (const bad of [...HOSTILE, '', 'us', '21', 'us21.evil.com', 'us-21']) expect(mailchimpDataCenter(bad)).toBe('')
  })
})

describe('publicHttpsBaseUrl', () => {
  it('keeps origin and sub-directory, drops query, fragment and trailing slashes', () => {
    expect(publicHttpsBaseUrl('https://shop.example.com/')).toBe('https://shop.example.com')
    expect(publicHttpsBaseUrl('https://example.com/store/?x=1#y')).toBe('https://example.com/store')
  })
  it('refuses http, private and metadata hosts, and embedded credentials', () => {
    for (const bad of [
      'http://shop.example.com',
      'https://169.254.169.254/latest',
      'https://127.0.0.1',
      'https://localhost',
      'https://10.0.0.5',
      'https://192.168.1.10',
      'https://service.internal',
      'https://user:pw@shop.example.com',
      'ftp://shop.example.com',
      'not a url',
      '',
    ]) {
      expect(publicHttpsBaseUrl(bad)).toBe('')
    }
  })
})

describe('validateConnectorHostFields (credential creation)', () => {
  it('passes valid values and unrelated integrations', () => {
    expect(validateConnectorHostFields('shopify', { shop: 'acme' })).toBeNull()
    expect(validateConnectorHostFields('jira', { site: 'acme.atlassian.net' })).toBeNull()
    expect(validateConnectorHostFields('mailchimp', { dc: 'us21' })).toBeNull()
    expect(validateConnectorHostFields('activecampaign', { account: 'acme' })).toBeNull()
    expect(validateConnectorHostFields('bamboohr', { site: 'acme' })).toBeNull()
    expect(validateConnectorHostFields('woocommerce', { shop: 'https://shop.example.com' })).toBeNull()
    expect(validateConnectorHostFields('gitlab', { site: 'https://gitlab.example.com' })).toBeNull()
    expect(validateConnectorHostFields('gitlab', { site: 'https://gitlab.example.com/api/v4' })).toBeNull()
    for (const integration of ['magento', 'marketo', 'insightly', 'jenkins', 'chargebee', 'chargify', 'mastodon', 'workday', 'nocodb', 'baserow', 'deputy', 'mailchimp_extra', 'freshdesk_extra', 'woocommerce_extra', 'capsule_crm', 'supabase_extra']) {
      expect(validateConnectorHostFields(integration, { baseUrl: 'https://tenant.example.com' })).toBeNull()
    }
    expect(validateConnectorHostFields('slack', { shop: 'anything at all' })).toBeNull()
    expect(validateConnectorHostFields('shopify', {})).toBeNull()
  })
  it('rejects hostile values for every affected integration', () => {
    expect(validateConnectorHostFields('shopify', { shop: '169.254.169.254' })).toContain('shop')
    expect(validateConnectorHostFields('jira', { site: 'evil.com' })).toContain('site')
    expect(validateConnectorHostFields('mailchimp', { dc: 'evil.com#' })).toContain('dc')
    expect(validateConnectorHostFields('activecampaign', { account: 'a@evil.com' })).toContain('account')
    expect(validateConnectorHostFields('bamboohr', { site: '../x' })).toContain('site')
    expect(validateConnectorHostFields('woocommerce', { shop: 'http://shop.example.com' })).toContain('shop')
    for (const site of ['http://gitlab.example.com', 'https://127.0.0.1', 'https://169.254.169.254', 'https://service.internal', 'https://user:pw@gitlab.example.com']) {
      expect(validateConnectorHostFields('gitlab', { site })).toContain('site')
    }
    for (const integration of ['magento', 'marketo', 'insightly', 'jenkins', 'chargebee', 'chargify', 'mastodon', 'workday', 'nocodb', 'baserow', 'deputy', 'mailchimp_extra', 'freshdesk_extra', 'woocommerce_extra']) {
      expect(validateConnectorHostFields(integration, { baseUrl: 'http://127.0.0.1' })).toContain('baseUrl')
      expect(validateConnectorHostFields(integration, { baseUrl: 'https://169.254.169.254' })).toContain('baseUrl')
    }
  })
})

describe('connectors never send a request to a hostile host', () => {
  it('shopify', async () => {
    const urls = recordFetch()
    for (const shop of HOSTILE) {
      const r = await shopifyConnector.operations.list_orders.execute(ctx({ apiKey: 'shpat_x', shop }), {})
      expect(r.error).toBeTruthy()
    }
    expect(urls).toEqual([])
  })

  it('jira', async () => {
    const urls = recordFetch()
    for (const site of HOSTILE) {
      const r = await jiraConnector.operations.get_issue.execute(ctx({ username: 'a@b.com', password: 't', site }), { issue_key: 'P-1' })
      expect(r.error).toBeTruthy()
    }
    expect(urls).toEqual([])
  })

  it('mailchimp', async () => {
    const urls = recordFetch()
    for (const dc of HOSTILE) {
      const r = await mailchimpConnector.operations.list_lists.execute(ctx({ apiKey: 'k-us21', dc }), {})
      expect(r.error).toBeTruthy()
    }
    expect(urls).toEqual([])
  })

  it('activecampaign', async () => {
    const urls = recordFetch()
    for (const account of HOSTILE) {
      const r = await activecampaignConnector.operations.list_contacts.execute(ctx({ apiKey: 'k', account }), {})
      expect(r.error).toBeTruthy()
    }
    expect(urls).toEqual([])
  })

  it('bamboohr', async () => {
    const urls = recordFetch()
    for (const site of HOSTILE) {
      const r = await bamboohrConnector.operations.list_employees.execute(ctx({ apiKey: 'k', site }), {})
      expect(r.error).toBeTruthy()
    }
    expect(urls).toEqual([])
  })

  it('woocommerce (https and public hosts only)', async () => {
    const urls = recordFetch()
    for (const shop of ['http://shop.example.com', 'https://169.254.169.254', 'https://localhost', 'https://10.0.0.1', 'https://u:p@shop.example.com']) {
      const r = await woocommerceConnector.operations.list_orders.execute(ctx({ apiKey: 'ck', password: 'cs', shop }), {})
      expect(r.error).toBeTruthy()
    }
    expect(urls).toEqual([])
  })

  it('GitLab rejects unsafe custom hosts before invoking the outbound transport', async () => {
    const urls = recordFetch()
    for (const site of ['http://gitlab.example.com', 'https://127.0.0.1', 'https://169.254.169.254', 'https://service.internal', 'https://user:pw@gitlab.example.com']) {
      const result = await gitlabConnector.operations.list_projects.execute(ctx({ accessToken: 'gitlab-secret', site }), {})
      expect(result.error).toBeTruthy()
    }
    expect(urls).toEqual([])
  })

  it('GitLab event polling rejects unsafe custom hosts before outbound transport', async () => {
    const urls = recordFetch()
    await expect(gitlabEventTriggerProvider.poll(
      { auth: { site: 'https://127.0.0.1', accessToken: 'gitlab-secret' } } as never,
      { projectId: '123' } as never,
      { lastId: '' } as never,
    )).rejects.toThrow()
    expect(urls).toEqual([])
  })

  it('still reaches the vendor host for valid values', async () => {
    const urls = recordFetch()
    await shopifyConnector.operations.list_orders.execute(ctx({ apiKey: 'shpat_x', shop: 'acme' }), {})
    await jiraConnector.operations.get_issue.execute(ctx({ username: 'a@b.com', password: 't', site: 'acme' }), { issue_key: 'P-1' })
    await mailchimpConnector.operations.list_lists.execute(ctx({ apiKey: 'k-us21', dc: 'us21' }), {})
    await activecampaignConnector.operations.list_contacts.execute(ctx({ apiKey: 'k', account: 'acme' }), {})
    await bamboohrConnector.operations.list_employees.execute(ctx({ apiKey: 'k', site: 'acme' }), {})
    await woocommerceConnector.operations.list_orders.execute(ctx({ apiKey: 'ck', password: 'cs', shop: 'https://shop.example.com' }), {})
    await gitlabConnector.operations.list_projects.execute(ctx({ accessToken: 'token', site: 'https://gitlab.example.com/api/v4' }), {})
    const hosts = urls.map(u => new URL(u).host)
    expect(hosts).toEqual([
      'acme.myshopify.com',
      'acme.atlassian.net',
      'us21.api.mailchimp.com',
      'acme.api-us1.com',
      'api.bamboohr.com',
      'shop.example.com',
      'gitlab.example.com',
    ])
  })
})
