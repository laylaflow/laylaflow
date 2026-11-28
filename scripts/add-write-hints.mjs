#!/usr/bin/env node
/**
 * Append the write-safety hint ("Writes data — put a Human Approval step
 * before this.") to the descriptions of runtime ops that mutate provider
 * state. Read-via-POST operations (searches, reports, quotes) are excluded —
 * the hint means "this changes data at the provider", not "this uses POST".
 * Idempotent: skips descriptions that already carry a hint.
 */
import { readFileSync, writeFileSync } from 'node:fs'

const HINT = 'Writes data — put a Human Approval step before this.'

// file -> op keys that mutate provider state (verified against each op's code)
const MUTATORS = {
  'airtable.ts': ['create_record', 'update_record', 'delete_record'],
  'dropbox.ts': ['upload_file'],
  'freshdesk.ts': ['update_ticket'],
  'github.ts': ['create_issue', 'create_webhook', 'create_pr_comment'],
  'gmail-extra.ts': ['send_email'],
  'google-calendar.ts': ['create_event'],
  'google-sheets.ts': ['append_row', 'update_cells'],
  'helpscout.ts': ['update_conversation'],
  'hubspot.ts': ['create_contact', 'update_deal'],
  'linkedin.ts': ['post_share'],
  'notion.ts': ['create_page', 'update_page', 'append_blocks'],
  's3.ts': ['upload', 'delete_object'],
  'salesforce.ts': ['create_record', 'update_record'],
  'sendgrid.ts': ['send_email', 'add_contact'],
  'slack-extra.ts': ['update_message'],
  'stripe.ts': ['create_charge', 'create_customer', 'create_payment_intent'],
  'twilio.ts': ['send_sms', 'send_whatsapp'],
  'zendesk.ts': ['update_ticket'],
}

const DIR = 'src/services/connectors'
let totalChanged = 0

for (const [file, ops] of Object.entries(MUTATORS)) {
  const path = `${DIR}/${file}`
  let src = readFileSync(path, 'utf8')
  let fileChanged = 0
  for (const opKey of ops) {
    // Locate the op block: `    <key>: {` ... to the matching `    },` line.
    const blockStart = src.indexOf(`    ${opKey}: {`)
    if (blockStart === -1) { console.log(`MISSING op ${file}.${opKey}`); continue }
    const blockEnd = src.indexOf('\n    },', blockStart)
    if (blockEnd === -1) { console.log(`UNBOUNDED op ${file}.${opKey}`); continue }
    const block = src.slice(blockStart, blockEnd)

    const descM = /description:\s*'((?:[^'\\]|\\.)*)'/.exec(block)
    if (!descM) { console.log(`NO DESC ${file}.${opKey}`); continue }
    if (/Writes data|Human Approval/i.test(descM[1])) { continue }

    const desc = descM[1]
    const needsPeriod = !/[.!?]$/.test(desc)
    const newDesc = `${desc}${needsPeriod ? '.' : ''} ${HINT}`
    const newBlock = block.replace(descM[0], `description: '${newDesc}'`)
    src = src.slice(0, blockStart) + newBlock + src.slice(blockEnd)
    fileChanged++
  }
  if (fileChanged) writeFileSync(path, src)
  totalChanged += fileChanged
  console.log(`${file}: ${fileChanged} descriptions updated`)
}
console.log(`total: ${totalChanged}`)
