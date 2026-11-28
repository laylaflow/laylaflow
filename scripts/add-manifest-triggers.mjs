#!/usr/bin/env node
/**
 * Codemod: add event-trigger declarations to connector-sdk.ts manifests for
 * every polling provider whose manifest lacks one. Trigger keys use the
 * canonical INTEGRATION_EVENTS event names so the catalog matches what the
 * event-trigger node actually emits. Outputs mirror each provider's payload.
 * Idempotent: skips manifests that already declare the trigger key.
 */
import { readFileSync, writeFileSync } from 'node:fs'

const FILE = 'src/services/connector-sdk.ts'

// key -> trigger entry (key === INTEGRATION_EVENTS[integration])
const TRIGGERS = {
  discord: { key: 'new_message', name: 'New Message', description: 'Triggered when a new message is posted in the watched channel', outputs: { id: 'string', content: 'string', authorId: 'string', authorUsername: 'string', authorIsBot: 'boolean', channelId: 'string', timestamp: 'string', attachmentCount: 'number' } },
  sentry: { key: 'new_unresolved_issue', name: 'New Unresolved Issue', description: 'Triggered when a new unresolved issue appears in the Sentry project', outputs: { id: 'string', shortId: 'string', title: 'string', permalink: 'string', level: 'string', status: 'string', firstSeen: 'string', lastSeen: 'string', count: 'number', projectSlug: 'string' } },
  monday: { key: 'new_item', name: 'New Item', description: 'Triggered when a new item is created on the watched board', outputs: { id: 'string', name: 'string', boardId: 'string', groupId: 'string', groupTitle: 'string', createdAt: 'string' } },
  mixpanel: { key: 'new_event', name: 'New Event', description: 'Triggered on new tracked Mixpanel events', outputs: { eventName: 'string', distinctId: 'string', time: 'number', properties: 'object' } },
  pipedrive: { key: 'new_deal', name: 'New Deal', description: 'Triggered when a new deal is created in Pipedrive', outputs: { id: 'string', title: 'string', value: 'number', currency: 'string', status: 'string', personId: 'string', orgId: 'string', stageId: 'string', addTime: 'string' } },
  woocommerce: { key: 'new_order', name: 'New Order', description: 'Triggered when a new order is placed in the WooCommerce shop', outputs: { id: 'number', status: 'string', total: 'string', currency: 'string', customerId: 'number', customerEmail: 'string', customerName: 'string', paymentMethod: 'string', paymentMethodTitle: 'string', dateCreated: 'string' } },
  linear: { key: 'new_issue', name: 'New Issue', description: 'Triggered when a new issue is created in Linear', outputs: { id: 'string', identifier: 'string', title: 'string', teamId: 'string', teamKey: 'string', assigneeId: 'string', assigneeName: 'string', status: 'string', priority: 'number', url: 'string', createdAt: 'string' } },
  jira: { key: 'new_issue', name: 'New Issue', description: 'Triggered when a new issue is created in the Jira cloud site', outputs: { id: 'string', key: 'string', summary: 'string', projectKey: 'string', projectName: 'string', statusName: 'string', assigneeId: 'string', assigneeDisplayName: 'string', reporterId: 'string', reporterDisplayName: 'string', created: 'string' } },
  asana: { key: 'new_task', name: 'New Task', description: 'Triggered when a new task is created in the watched Asana project', outputs: { gid: 'string', name: 'string', completed: 'boolean', assigneeGid: 'string', dueOn: 'string', dueAt: 'string', modifiedAt: 'string', createdAt: 'string', projectGid: 'string' } },
  notion: { key: 'new_page', name: 'New Page', description: 'Triggered when a new page is created in a watched Notion database', outputs: { id: 'string', url: 'string', title: 'string', parentId: 'string', parentType: 'string', createdBy: 'string', createdTime: 'string', lastEditedTime: 'string' } },
  clickup: { key: 'new_task', name: 'New Task', description: 'Triggered when a new task is created in the watched ClickUp list', outputs: { id: 'string', name: 'string', status: 'string', statusColor: 'string', dueDate: 'string', url: 'string', dateCreated: 'string' } },
  trello: { key: 'new_card', name: 'New Card', description: 'Triggered when a new card is created in the watched Trello list', outputs: { id: 'string', name: 'string', shortUrl: 'string', url: 'string', listId: 'string', boardId: 'string', due: 'string', closed: 'boolean' } },
  mailchimp: { key: 'new_subscriber', name: 'New Subscriber', description: 'Triggered when a new subscriber joins the watched Mailchimp list', outputs: { id: 'string', emailAddress: 'string', listId: 'string', status: 'string', signupTimestamp: 'string', optinTimestamp: 'string', lastChanged: 'string', mergeFields: 'object' } },
  klaviyo: { key: 'new_profile', name: 'New Profile', description: 'Triggered when a new profile is created in Klaviyo', outputs: { id: 'string', email: 'string', phone: 'string', firstName: 'string', lastName: 'string', organization: 'string', title: 'string', created: 'string' } },
  convertkit: { key: 'new_subscriber', name: 'New Subscriber', description: 'Triggered when a new subscriber is added in ConvertKit', outputs: { id: 'number', emailAddress: 'string', firstName: 'string', state: 'string', signupTime: 'string' } },
  intercom: { key: 'new_conversation', name: 'New Conversation', description: 'Triggered when a new conversation is started in Intercom', outputs: { id: 'string', state: 'string', createdAt: 'number', updatedAt: 'number', contactId: 'string', sourceType: 'string', channel: 'string' } },
  box: { key: 'new_file', name: 'New File', description: 'Triggered when a new file appears in the watched Box folder', outputs: { id: 'string', name: 'string', size: 'number', modifiedAt: 'string', etag: 'string', type: 'string' } },
  todoist: { key: 'new_task', name: 'New Task', description: 'Triggered when a new task is created in Todoist', outputs: { id: 'string', content: 'string', projectId: 'string', sectionId: 'string', parentId: 'string', priority: 'number', url: 'string', createdAt: 'string' } },
  basecamp: { key: 'new_todo', name: 'New Todo', description: 'Triggered when a new todo is created on the watched Basecamp todolist', outputs: { id: 'string', content: 'string', dueOn: 'string', completed: 'boolean', createdAt: 'string', bucketId: 'string', todolistId: 'string' } },
  greenhouse: { key: 'new_candidate', name: 'New Candidate', description: 'Triggered when a new candidate is created in Greenhouse', outputs: { id: 'number', firstName: 'string', lastName: 'string', createdAt: 'string' } },
  lever: { key: 'new_candidate', name: 'New Candidate', description: 'Triggered when a new candidate is created in Lever', outputs: { id: 'string', name: 'string', tags: 'array', createdAt: 'number' } },
  bamboohr: { key: 'new_employee', name: 'New Employee', description: 'Triggered when a new employee is added in BambooHR', outputs: { id: 'string', displayName: 'string', jobTitle: 'string', department: 'string', location: 'string', workEmail: 'string', workPhone: 'string' } },
  docusign: { key: 'new_envelope', name: 'New Envelope', description: 'Triggered when a new envelope is created in DocuSign', outputs: { envelopeId: 'string', status: 'string', subject: 'string', senderUserName: 'string', senderEmail: 'string', sentDate: 'string', createdDate: 'string' } },
  mailgun: { key: 'new_event', name: 'New Event', description: 'Triggered on new Mailgun delivery events for the watched domain', outputs: { id: 'string', event: 'string', recipient: 'string', subject: 'string', messageId: 'string', timestamp: 'number' } },
  postmark: { key: 'new_bounce', name: 'New Bounce', description: 'Triggered when Postmark records an email bounce', outputs: { id: 'number', email: 'string', subject: 'string', type: 'string', typeCode: 'number', bouncedAt: 'string', dumpAvailable: 'boolean', inactive: 'boolean', canActivate: 'boolean' } },
  gitlab: { key: 'new_merge_request', name: 'New Merge Request', description: 'Triggered when a new merge request is opened in the GitLab project', outputs: { id: 'number', iid: 'number', title: 'string', state: 'string', sourceBranch: 'string', targetBranch: 'string', authorId: 'number', authorUsername: 'string', url: 'string', createdAt: 'string' } },
  vercel: { key: 'new_deployment', name: 'New Deployment', description: 'Triggered when a new deployment is created in the Vercel project', outputs: { id: 'string', uid: 'string', url: 'string', state: 'string', readyState: 'string', target: 'string', createdAt: 'number', ready: 'number', projectId: 'string' } },
  wise: { key: 'new_transfer', name: 'New Transfer', description: 'Triggered on new Wise transfers for the profile', outputs: { id: 'number', status: 'string', reference: 'string', recipientId: 'number', recipientName: 'string', sourceValue: 'number', targetValue: 'number', createdAt: 'string' } },
  amplitude: { key: 'new_event', name: 'New Event', description: 'Triggered on new Amplitude events of the configured type', outputs: { eventType: 'string', userId: 'string', deviceId: 'string', timeMs: 'number', properties: 'object' } },
  miro: { key: 'new_page', name: 'New Board', description: 'Triggered when a new board is created or discovered in Miro', outputs: { id: 'string', name: 'string', description: 'string', viewLink: 'string', sharingPolicy: 'string' } },
  google_analytics_4: { key: 'new_report_row', name: 'New Report Row', description: 'Triggered when the GA4 report returns new rows', outputs: { rowId: 'string' } },
  plaid: { key: 'new_transaction', name: 'New Transaction', description: 'Triggered on new Plaid transactions for the linked account', outputs: { id: 'string', accountId: 'string', amount: 'number', date: 'string', name: 'string', merchantName: 'string', currencyCode: 'string', category: 'string', pending: 'boolean' } },
  stripe_billing: { key: 'new_subscription', name: 'New Subscription', description: 'Triggered when a new Stripe subscription is created', outputs: { id: 'string', customerId: 'string', status: 'string', priceId: 'string', quantity: 'number', currentPeriodStart: 'number', currentPeriodEnd: 'number', cancelAt: 'number', cancelAtPeriodEnd: 'boolean', created: 'number' } },
  bigcommerce: { key: 'new_order', name: 'New Order', description: 'Triggered when a new BigCommerce order is created', outputs: { id: 'string', status: 'string', statusId: 'number', total: 'string', currency: 'string', customerId: 'number', customerEmail: 'string', customerName: 'string', paymentStatus: 'string', dateCreated: 'string' } },
  segment: { key: 'new_destination', name: 'New Destination', description: 'Triggered when a new Segment destination is added', outputs: { id: 'string', name: 'string', enabled: 'boolean', type: 'string' } },
  webflow: { key: 'new_collection_item', name: 'New Collection Item', description: 'Triggered when a new item is added to a Webflow collection', outputs: { id: 'string', name: 'string', slug: 'string', archived: 'boolean', draft: 'boolean', createdOn: 'string', updatedOn: 'string', fieldData: 'object' } },
  close_crm: { key: 'new_lead', name: 'New Lead', description: 'Triggered when a new lead is recorded in Close CRM', outputs: { id: 'string', action: 'string', objectType: 'string', objectId: 'string', leadId: 'string', dateCreated: 'string', dateUpdated: 'string', userId: 'string', data: 'object', previousData: 'object' } },
  outreach: { key: 'new_prospect', name: 'New Prospect', description: 'Triggered when a new prospect is created in Outreach', outputs: { id: 'string', firstName: 'string', lastName: 'string', companyName: 'string', emails: 'array', createdAt: 'string' } },
  mailerlite: { key: 'new_subscriber', name: 'New Subscriber', description: 'Triggered when a new subscriber is added to MailerLite', outputs: { id: 'string', emailAddress: 'string', status: 'string', source: 'string', createdAt: 'string' } },
  customer_io: { key: 'new_event', name: 'New Event', description: 'Triggered when a new workspace event is recorded in Customer.io', outputs: { id: 'string', action: 'string', timestamp: 'number', userId: 'number', serviceAccountId: 'number', data: 'object', changedFrom: 'object', changedTo: 'object' } },
  iterable: { key: 'new_list', name: 'New List', description: 'Triggered when a new static list is created in Iterable', outputs: { id: 'string', name: 'string', description: 'string', listType: 'string', createdAt: 'number', updatedAt: 'number' } },
  smartsheet: { key: 'new_row', name: 'New Row', description: 'Triggered when a new row is added to a Smartsheet', outputs: { id: 'string', rowNumber: 'number', createdAt: 'string', modifiedAt: 'string', cells: 'array' } },
  coda: { key: 'new_row', name: 'New Row', description: 'Triggered when a new row is added to a Coda table', outputs: { id: 'string', name: 'string', type: 'string', createdAt: 'string', updatedAt: 'string', values: 'object' } },
  supabase: { key: 'new_row', name: 'New Row', description: 'Triggered when a new row is inserted into the configured Supabase table', outputs: { id: 'string', createdAt: 'string' } },
  aircall: { key: 'new_call', name: 'New Call', description: 'Triggered when a new Aircall call is recorded', outputs: { id: 'string', direction: 'string', status: 'string', startedAt: 'string', endedAt: 'string', duration: 'number', phoneNumber: 'string', contactId: 'number', userId: 'number' } },
  ringcentral: { key: 'new_call', name: 'New Call', description: 'Triggered when a new RingCentral call is recorded', outputs: { id: 'string', direction: 'string', type: 'string', result: 'string', startTime: 'string', duration: 'number', fromPhoneNumber: 'string', fromName: 'string', toPhoneNumber: 'string', toName: 'string' } },
  getresponse: { key: 'new_subscriber', name: 'New Subscriber', description: 'Triggered when a new GetResponse contact is created', outputs: { id: 'string', email: 'string', name: 'string', campaignId: 'string', origin: 'string', createdOn: 'string' } },
  attentive: { key: 'new_subscriber', name: 'New Subscriber', description: 'Triggered when a new subscriber is added in Attentive', outputs: { id: 'string', email: 'string', phone: 'string', createdAt: 'string' } },
  front: { key: 'new_conversation', name: 'New Conversation', description: 'Triggered when a new conversation is created in Front', outputs: { id: 'string', status: 'string', subject: 'string', createdAt: 'string', updatedAt: 'string' } },
  podium: { key: 'new_message', name: 'New Message', description: 'Triggered when a new customer message is received in Podium', outputs: { id: 'string', body: 'string', createdAt: 'string', participantId: 'string' } },
  notion_databases: { key: 'new_page', name: 'New Page', description: 'Triggered when a new page is created in a Notion database', outputs: { id: 'string', url: 'string', title: 'string', parentId: 'string', parentType: 'string', createdTime: 'string', lastEditedTime: 'string' } },
  hubspot_deals: { key: 'new_deal', name: 'New Deal', description: 'Triggered when a new deal is created in HubSpot', outputs: { id: 'string', dealName: 'string', amount: 'number', dealStage: 'string', createdDate: 'string', closedDate: 'string' } },
  posthog: { key: 'new_event', name: 'New Event', description: 'Triggered when a new event is captured in PostHog', outputs: { id: 'string', event: 'string', distinctId: 'string', timestamp: 'string' } },
  split: { key: 'new_event', name: 'New Event', description: 'Triggered when a new Split feature flag is discovered', outputs: { id: 'string', name: 'string', description: 'string', status: 'string', trafficType: 'string' } },
  linear_projects: { key: 'new_task', name: 'New Task', description: 'Triggered when a new Linear project is created', outputs: { id: 'string', name: 'string', description: 'string', state: 'string' } },
  monday_updates: { key: 'new_update', name: 'New Update', description: 'Triggered when a new update is posted in Monday.com', outputs: { id: 'string', body: 'string', createdAt: 'string', creatorId: 'string', creatorName: 'string' } },
  freshdesk_tickets: { key: 'new_event', name: 'New Ticket', description: 'Triggered when a new ticket is created in Freshdesk', outputs: { id: 'string', subject: 'string', status: 'number', priority: 'number', createdAt: 'string', updatedAt: 'string' } },
}

function serialize(entry) {
  const outputs = Object.entries(entry.outputs).map(([k, v]) => `${k}: '${v}'`).join(', ')
  return `{ key: '${entry.key}', name: '${entry.name}', description: '${entry.description}', outputs: { ${outputs} } }`
}

let src = readFileSync(FILE, 'utf8')
let changed = 0
const skipped = []

for (const [integrationKey, entry] of Object.entries(TRIGGERS)) {
  // Locate the manifest block for this integration: first `key: '<K>',` whose
  // next non-space content is `name:`.
  const keyRe = new RegExp(`key: '${integrationKey}',\\s*\\n\\s*name:|key: '${integrationKey}', name:`)
  const m = keyRe.exec(src)
  if (!m) { skipped.push(`${integrationKey}: manifest not found`); continue }
  const start = m.index
  // Block ends at the next manifest opening (`  {\n    key: '` or `{\n    key:`) after start.
  const nextM = /(^|\n)(  )?\{\n\s{2,4}key: '/g
  nextM.lastIndex = start + 10
  const nm = nextM.exec(src)
  const end = nm ? nm.index + nm[0].length : src.length
  const block = src.slice(start, end)

  if (block.includes(`key: '${entry.key}'`)) { skipped.push(`${integrationKey}: already declares ${entry.key}`); continue }

  const entryStr = serialize(entry)
  let newBlock
  const emptyTriggers = /triggers: \[\],/
  const openTriggers = /triggers: \[\n((?:\s*\{.*\},?\n)*)(\s*)\],/
  if (emptyTriggers.test(block)) {
    newBlock = block.replace(emptyTriggers, `triggers: [\n      ${entryStr},\n    ],`)
  } else if (openTriggers.test(block)) {
    // Append into the existing array: insert before the closing `],`.
    newBlock = block.replace(openTriggers, (whole, inner) => {
      const lines = inner.trimEnd()
      return `triggers: [\n${lines ? lines + '\n      ' : '      '}${entryStr},\n    ],`
    })
  } else { skipped.push(`${integrationKey}: triggers array not parsed`); continue }

  if (newBlock === block) { skipped.push(`${integrationKey}: no change`); continue }
  src = src.slice(0, start) + newBlock + src.slice(end)
  changed++
}

writeFileSync(FILE, src)
console.log(`inserted: ${changed}`)
for (const s of skipped) console.log(`  skipped: ${s}`)
