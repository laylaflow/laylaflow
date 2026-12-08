/**
 * Turns a failed step's technical error into words a business owner can act on.
 * Deterministic and offline: it needs no AI key. The original message stays available as detail.
 */

export interface FriendlyError {
  /** One plain sentence: what went wrong. */
  title: string
  /** What the person should do next. */
  action: string
  /** True when rerunning could repeat something that already happened. */
  checkBeforeRerun?: boolean
}

type Rule = { match: (code: string, message: string) => boolean; result: FriendlyError }

const byCode = (...codes: string[]) => (code: string) => codes.includes(code)
const byCodePrefix = (...prefixes: string[]) => (code: string) => prefixes.some(prefix => code.startsWith(prefix))
const byMessage = (pattern: RegExp) => (_code: string, message: string) => pattern.test(message)

const RULES: Rule[] = [
  {
    // First on purpose: a rerun here can do the same thing twice.
    match: byCode('PROVIDER_OUTCOME_UNKNOWN'),
    result: {
      title: 'The request was sent, but no answer came back, so we cannot tell whether it went through.',
      action: 'Check the other app first (for example your sent emails or payments) before running this step again, so it is not done twice.',
      checkBeforeRerun: true,
    },
  },
  {
    match: byCode('INVALID_AI_CREDENTIAL', 'OPENAI_API_ERROR', 'UNSUPPORTED_AI_PROVIDER', 'INVALID_AI_MODEL'),
    result: {
      title: 'The AI service did not accept the request.',
      action: 'Check the AI key and the chosen model in the AI settings, then run again.',
    },
  },
  {
    match: (code) => byCode('MISSING_CREDENTIALS', 'MISSING_API_KEY')(code) || (byCodePrefix('INVALID_', 'CUSTOM_CONNECTOR_CREDENTIAL')(code) && /CREDENTIAL/.test(code)),
    result: {
      title: 'This step needs a connected account that is missing or no longer valid.',
      action: 'Open Credentials, reconnect the account used by this step, then run again from this step.',
    },
  },
  {
    match: byCodePrefix('AI_BUDGET'),
    result: {
      title: 'Your AI spending limit stopped this step.',
      action: 'Raise the limit in AI Governance, or shorten what this step sends to the AI, then run again.',
    },
  },
  {
    match: byCode('UNSAFE_URL', 'UNSAFE_BASE_URL', 'HTTP_REDIRECT_BLOCKED'),
    result: {
      title: 'The web address was blocked for safety (it points to a private place or keeps redirecting).',
      action: 'Use the public https address of the service you want to reach.',
    },
  },
  {
    match: byCode('RESPONSE_TOO_LARGE', 'REQUEST_TOO_LARGE', 'HEADERS_TOO_LARGE', 'TOO_MANY_HEADERS'),
    result: {
      title: 'The amount of data was too large for this step.',
      action: 'Send or ask for less data, for example one page of results instead of everything.',
    },
  },
  {
    match: byCode('SECRET_HEADER_IN_WORKFLOW'),
    result: {
      title: 'A password or key is typed directly into this workflow.',
      action: 'Remove it from the step and store it under Credentials instead, so it stays private.',
    },
  },
  {
    match: byCode('MAPPING_INVALID', 'FORMULA_ERROR', 'FORMULA_REQUIRED', 'INVALID_CONDITION', 'ROUTER_ROUTE_INVALID', 'ROUTER_ERROR', 'INVALID_METHOD'),
    result: {
      title: 'A value, formula or rule in this step is not set up correctly.',
      action: 'Open this step, check the fields that use data from earlier steps, fix them, then run again.',
    },
  },
  {
    match: byCode('JSON_SCHEMA_VALIDATION_FAILED', 'INVALID_JSON_SCHEMA'),
    result: {
      title: 'The data did not have the shape this step expects.',
      action: 'Check which fields the step requires and make sure the earlier step provides them.',
    },
  },
  {
    match: byCode('MERGE_INPUTS_EMPTY'),
    result: {
      title: 'Nothing arrived to be combined.',
      action: 'Check that the steps before this one ran and produced data.',
    },
  },
  {
    // The automatic retry layer already tried this step a few times before the failure surfaced.
    match: byCode('PROVIDER_RATE_LIMITED', 'PROVIDER_TIMEOUT'),
    result: {
      title: 'The other service kept saying it was too busy for this step, even after several automatic tries.',
      action: 'Wait a few minutes and run again from this step, or slow the workflow down, for example by adding a delay before this step.',
    },
  },
  {
    match: byCode('SLACK_API_ERROR', 'GMAIL_API_ERROR', 'WHATSAPP_CONFIG', 'INVALID_EMAIL_HEADER'),
    result: {
      title: 'The app this step talks to refused the request.',
      action: 'Check that the account is still connected and that the recipient, channel or message is valid.',
    },
  },
  {
    match: byCodePrefix('RAG_'),
    result: {
      title: 'The knowledge base could not answer this step.',
      action: 'Check that a project is selected and that the knowledge base has documents.',
    },
  },
  {
    match: byCode('WORKER_ERROR'),
    result: {
      title: 'Something went wrong on our side while running this step.',
      action: 'Run it again. If it keeps happening, contact support and mention the time of the run.',
    },
  },
  // Plain messages from outside services, when there is no specific code.
  { match: byMessage(/\b401\b|unauthori[sz]ed|invalid (api )?key|authentication/i), result: { title: 'The other service did not accept the login for this step.', action: 'Reconnect the account under Credentials, then run again.' } },
  { match: byMessage(/\b403\b|forbidden|permission/i), result: { title: 'The connected account is not allowed to do this.', action: 'Give the account the needed permission in the other app, or connect a different account.' } },
  { match: byMessage(/\b404\b|not found/i), result: { title: 'The other service could not find what this step asked for.', action: 'Check the address, ID or name used in this step.' } },
  { match: byMessage(/\b429\b|rate.?limit|too many requests/i), result: { title: 'The other service says you are sending too much, too fast.', action: 'Wait a few minutes and run again, or slow the workflow down.' } },
  { match: byMessage(/time(d)? ?out|ETIMEDOUT|ECONNRESET/i), result: { title: 'The other service took too long to answer.', action: 'Try again in a moment. If it repeats, the other service may be having problems.' } },
  { match: byMessage(/ENOTFOUND|ECONNREFUSED|fetch failed|network|getaddrinfo/i), result: { title: 'We could not reach the other service.', action: 'Check the web address in this step, and check that the service is online.' } },
  { match: byMessage(/\b5\d\d\b|server error|bad gateway|service unavailable/i), result: { title: 'The other service had an error on its side.', action: 'Wait a little and run again. Nothing in your workflow needs to change.' } },
  { match: byMessage(/Unexpected token|invalid json|JSON/i), result: { title: 'The answer that came back was not in a format we could read.', action: 'Check that the address returns data (JSON) and not a web page or an error page.' } },
]

const FALLBACK: FriendlyError = {
  title: 'This step failed.',
  action: 'Open the technical details below, check the settings of this step, then run again from this step.',
}

export function explainError(error: { message?: string | null; code?: string | null } | null | undefined): FriendlyError {
  const code = String(error?.code ?? '').toUpperCase()
  const message = String(error?.message ?? '')
  for (const rule of RULES) {
    if (rule.match(code, message)) return rule.result
  }
  return FALLBACK
}
