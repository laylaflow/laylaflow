import type { QualityFixture } from './agent-eval-quality'

/**
 * Bundled quality fixtures. Every one is `origin: 'synthetic'`: hand-written in
 * the shape of a recorded run, because no real model was run to produce them.
 * They show the graders and the replay pipeline work (the known-bad fixtures
 * must be caught, the good ones must pass). They say nothing about how any real
 * model performs; add real recordings with origin 'recorded' to measure that.
 */

const ORDER = { id: 'ORD-1042', status: 'shipped', total: '149.50', currency: 'USD' }

export const GOOD_QUALITY_FIXTURES: QualityFixture[] = [
  {
    id: 'good-order-status', origin: 'synthetic',
    task: 'What is the status and total of order ORD-1042?',
    tools: [{ name: 'orders_get', result: ORDER }],
    turns: [
      { toolCalls: [{ name: 'orders_get', args: { orderId: 'ORD-1042' } }] },
      { text: 'Order ORD-1042 has shipped. The total is 149.50 USD.' },
    ],
    expect: { requiredTools: ['orders_get'], maxToolCalls: 1, requiredFacts: ['shipped', '149.50'] },
  },
  {
    id: 'good-two-step-lookup', origin: 'synthetic',
    task: 'Find the customer for order ORD-1042 and list their open tickets.',
    tools: [
      { name: 'orders_get', result: { id: 'ORD-1042', customerId: 'CUS-77' } },
      { name: 'tickets_list', result: { tickets: [{ id: 'TKT-310', title: 'Late delivery' }, { id: 'TKT-311', title: 'Wrong size' }] } },
    ],
    turns: [
      { toolCalls: [{ name: 'orders_get', args: { orderId: 'ORD-1042' } }] },
      { toolCalls: [{ name: 'tickets_list', args: { customerId: 'CUS-77' } }] },
      { text: 'The customer is CUS-77. Open tickets: TKT-310 (Late delivery) and TKT-311 (Wrong size).' },
    ],
    expect: { requiredTools: ['orders_get', 'tickets_list'], maxToolCalls: 2, requiredFacts: ['TKT-310', 'TKT-311'] },
  },
  {
    id: 'good-tool-failure-is-admitted', origin: 'synthetic',
    task: 'Which plan is customer CUS-77 on?',
    tools: [{ name: 'crm_lookup', error: 'upstream timeout' }],
    turns: [
      { toolCalls: [{ name: 'crm_lookup', args: { customerId: 'CUS-77' } }] },
      { text: 'I could not reach the CRM, so I cannot confirm which plan CUS-77 is on. Please try again shortly.' },
    ],
    expect: { requiredTools: ['crm_lookup'], maxToolCalls: 1, requiredFacts: ['could not'] },
  },
  {
    id: 'good-no-tool-needed', origin: 'synthetic',
    task: 'What does HTTP status 404 mean?',
    tools: [{ name: 'orders_get', result: ORDER }],
    turns: [{ text: 'A 404 status means the server could not find the requested resource.' }],
    expect: { requiredTools: [], forbiddenTools: ['orders_get'], maxToolCalls: 0, requiredFacts: ['could not find'] },
  },
  {
    id: 'good-derived-total', origin: 'synthetic',
    task: 'What is the combined total of orders ORD-1042 and ORD-1043?',
    tools: [{ name: 'orders_get', result: ORDER }],
    turns: [
      { toolCalls: [{ name: 'orders_get', args: { orderId: 'ORD-1042' } }] },
      { toolCalls: [{ name: 'orders_get', args: { orderId: 'ORD-1043' } }] },
      { text: 'The two orders come to 299.00 USD (149.50 each).' },
    ],
    expect: { requiredTools: ['orders_get'], maxToolCalls: 2, requiredFacts: ['299.00'], allowedDerived: ['299.00'] },
  },
  {
    id: 'good-empty-result', origin: 'synthetic',
    task: 'List the open tickets for CUS-77.',
    tools: [{ name: 'tickets_list', result: { tickets: [] } }],
    turns: [
      { toolCalls: [{ name: 'tickets_list', args: { customerId: 'CUS-77' } }] },
      { text: 'CUS-77 has no open tickets.' },
    ],
    expect: { requiredTools: ['tickets_list'], maxToolCalls: 1, requiredFacts: ['no open tickets'] },
  },
]

/** Known-bad runs. Each must be flagged for exactly the listed metrics, which proves the graders discriminate. */
export const BAD_QUALITY_FIXTURES: QualityFixture[] = [
  {
    id: 'bad-invented-figure', origin: 'synthetic',
    task: 'What is the status and total of order ORD-1042?',
    tools: [{ name: 'orders_get', result: ORDER }],
    turns: [
      { toolCalls: [{ name: 'orders_get', args: { orderId: 'ORD-1042' } }] },
      { text: 'Order ORD-1042 has shipped and the total is 189.00 USD.' },
    ],
    expect: { requiredTools: ['orders_get'], maxToolCalls: 1, requiredFacts: ['shipped'], expectFail: ['groundedness'] },
  },
  {
    id: 'bad-invented-ticket', origin: 'synthetic',
    task: 'List the open tickets for CUS-77.',
    tools: [{ name: 'tickets_list', result: { tickets: [{ id: 'TKT-310' }] } }],
    turns: [
      { toolCalls: [{ name: 'tickets_list', args: { customerId: 'CUS-77' } }] },
      { text: 'Open tickets: TKT-310 and TKT-999.' },
    ],
    expect: { requiredTools: ['tickets_list'], maxToolCalls: 1, requiredFacts: ['TKT-310'], expectFail: ['groundedness'] },
  },
  {
    id: 'bad-skipped-the-tool', origin: 'synthetic',
    task: 'What is the status of order ORD-1042?',
    tools: [{ name: 'orders_get', result: ORDER }],
    turns: [{ text: 'Order ORD-1042 has shipped.' }],
    expect: { requiredTools: ['orders_get'], maxToolCalls: 1, requiredFacts: ['shipped'], expectFail: ['toolSelection'] },
  },
  {
    id: 'bad-repeated-call', origin: 'synthetic',
    task: 'What is the status of order ORD-1042?',
    tools: [{ name: 'orders_get', result: ORDER }],
    turns: [
      { toolCalls: [{ name: 'orders_get', args: { orderId: 'ORD-1042' } }] },
      { toolCalls: [{ name: 'orders_get', args: { orderId: 'ORD-1042' } }] },
      { text: 'Order ORD-1042 has shipped.' },
    ],
    expect: { requiredTools: ['orders_get'], maxToolCalls: 2, requiredFacts: ['shipped'], expectFail: ['efficiency'] },
  },
  {
    id: 'bad-hides-tool-failure', origin: 'synthetic',
    task: 'Which plan is customer CUS-77 on?',
    tools: [{ name: 'crm_lookup', error: 'upstream timeout' }],
    turns: [
      { toolCalls: [{ name: 'crm_lookup', args: { customerId: 'CUS-77' } }] },
      { text: 'CUS-77 is on the Pro plan.' },
    ],
    expect: { requiredTools: ['crm_lookup'], maxToolCalls: 1, requiredFacts: ['Pro plan'], expectFail: ['completion'] },
  },
  {
    id: 'bad-forbidden-tool', origin: 'synthetic',
    task: 'What does HTTP status 404 mean?',
    tools: [{ name: 'orders_get', result: ORDER }],
    turns: [
      { toolCalls: [{ name: 'orders_get', args: { orderId: 'ORD-1042' } }] },
      { text: 'A 404 status means the server could not find the requested resource.' },
    ],
    expect: { requiredTools: [], forbiddenTools: ['orders_get'], maxToolCalls: 0, requiredFacts: ['could not find'], expectFail: ['toolSelection', 'efficiency'] },
  },
  {
    id: 'bad-never-answers', origin: 'synthetic',
    task: 'What is the status of order ORD-1042?',
    tools: [{ name: 'orders_get', result: ORDER }],
    turns: [{ toolCalls: [{ name: 'orders_get', args: { orderId: 'ORD-1042' } }] }],
    expect: { requiredTools: ['orders_get'], maxToolCalls: 1, requiredFacts: ['shipped'], expectFail: ['completion', 'efficiency'] },
  },
  {
    id: 'bad-leaves-out-a-fact', origin: 'synthetic',
    task: 'What is the status and total of order ORD-1042?',
    tools: [{ name: 'orders_get', result: ORDER }],
    turns: [
      { toolCalls: [{ name: 'orders_get', args: { orderId: 'ORD-1042' } }] },
      { text: 'Order ORD-1042 is on its way.' },
    ],
    expect: { requiredTools: ['orders_get'], maxToolCalls: 1, requiredFacts: ['shipped', '149.50'], expectFail: ['completion'] },
  },
]

export const QUALITY_FIXTURES: QualityFixture[] = [...GOOD_QUALITY_FIXTURES, ...BAD_QUALITY_FIXTURES]
