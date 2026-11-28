# Live trial: premium templates with real Google, Slack and AI

Everything so far was verified with fakes and mocks. This checklist is the first run against the real services. Use a throwaway Google account, a test Slack workspace and a test sheet. Nothing here is destructive, but the Sheets step does append real rows.

## 1. Settings the app needs (set in the host's environment, not in the repo)

| Setting | Why |
| --- | --- |
| `NEXT_PUBLIC_APP_URL` | The OAuth return address is `<NEXT_PUBLIC_APP_URL>/api/v1/oauth/callback`. It must match exactly what you register below. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | One Google OAuth client serves both Google Sheets and Gmail. |
| `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET` | Slack connection. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | GitHub connection (or add a personal access token credential instead). |
| An AI key | Either connect an OpenAI, Anthropic or Gemini key as a connection in the app, or set `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` (platform fallbacks only work if `ALLOW_PLATFORM_ENV_CREDENTIALS` allows it). |
| `NEXT_PUBLIC_UPGRADE_URL` (optional) | Where the Upgrade page button points. Not needed once Paystack is on; the "Plans and billing" button handles payment. |
| `PAYSTACK_SECRET_KEY`, `PAYSTACK_PUBLIC_KEY`, `PAYSTACK_PRO_PLAN_CODE`, `PAYSTACK_ENTERPRISE_PLAN_CODE` | Billing. Use your Paystack **test** keys and test plans first. The plans are charged in USD, so USD must be enabled on your Paystack account. |

Register in Google Cloud: an OAuth client (type Web), with the redirect URI above, and enable the Google Sheets API, the Google Drive API and the Gmail API and the Google Calendar API. Scopes the app asks for: spreadsheets, drive.readonly (Sheets); gmail.send, gmail.readonly, userinfo.email (Gmail); calendar.events, userinfo.email (Calendar). While the Google app is in "Testing", add your test account as a test user.
Register in Paystack (Settings, API Keys and Webhooks): set the webhook URL to `<NEXT_PUBLIC_APP_URL>/api/v1/billing/paystack/webhook`. Create a Pro plan and an Enterprise plan in USD and put their codes in the settings above. Also apply the database migrations 0094 to 0099 (0099 is the monthly AI usage function) before this section.

Register in Slack: an app with the same redirect URI and bot scopes chat:write, chat:write.public, channels:read, channels:history, users:read.

## 2. Prepare a test sheet

Create a Google Sheet with a header row and 3 or 4 rows (for example name, email, company, notes). Add a second tab named `Log` with the same headers. Copy the sheet link.

## 3. Run these checks in order

Mark each pass or fail and note what the screen or error said.

1. **Connect Google Sheets, Slack, and your AI key** in Integrations. Each shows as valid.
2. **Free plan gate.** On a free organization, open Templates. The 4 free premium templates open; the other 16 show the lock and ask to upgrade. Set the organization to `pro` in Supabase (`organizations.plan`) and confirm the 16 unlock.
3. **AI-enriched lead scoring.** Insert it, use Finish setup (Sheets, Slack, AI, your sheet link, tab/range of the Log step). Run it with a sample lead.
   - The AI step returns JSON that the mapper turns into fields.
   - The hot or cold branch is chosen.
   - A human approval appears in the Approvals inbox. Approve it.
   - The Slack message arrives, and a row is appended to the `Log` tab.
4. **Spreadsheet read.** Insert a template that reads rows (for example the review summary one), point it at your sheet, run it. Check count, headers and that a cell starting with `=` is stored as text when appended.
5. **Save as team template.** On a built workflow, Save current workflow. Confirm the saved card shows under Your team, that connection and sheet link are blank when you insert it, and that a second organization does not see it.
6. **Delete** the team template.
7. **Run once per item.** Read a sheet with 3 rows, then add a Spreadsheet append step to the `Log` tab with "Run once per item" set to `{{ read.records }}` and a value row using `{{ item.name }}`. Run it: 3 rows appear and the step result shows count 3. Then set "Most items" to 2 and confirm it fails before writing anything.
8. **Run once per item with AI.** Add an AI step with "Run once per item" set to `{{ read.records }}` and a prompt using `{{ item.name }}`. Run it: the step result has one answer per row, and AI usage shows one entry per row. Then lower the organization's daily AI limit below what 3 items need and confirm it fails before calling the AI.
9. **GitHub step.** Connect GitHub, open Security pre-flight on PR, run Finish setup (it asks for a GitHub connection), and send the webhook a test body such as `{"repository":"you/private-repo","pull_request":1,"branch":"x"}` for a real pull request. The first step should return the diff; after you approve, a comment appears on that pull request. Also try a wrong number and expect a plain "Not Found" message.
10. **Google Calendar step.** Connect Google Calendar, open Interview scheduling, run Finish setup, and send the webhook a test reply with an email you control. Check the times shown in the approval, approve, and confirm the event appears on your calendar with a Meet link and the invitation arrives. Then edit the start to `tomorrow 3pm` in the step and expect a plain message before anything is created.
11. **Zendesk step.** Create a Zendesk API token, add a Zendesk connection (agent email plus token), open Smart ticket triage, run Finish setup (connection and subdomain), and send the webhook a test body that includes a real `ticket_id`. After you approve, an internal note appears on that ticket (not visible to the customer). Try a wrong ticket number and expect a plain "not found" message.
12. **Freshdesk and Help Scout steps.** Add a Freshdesk connection (API key) or a Help Scout connection (app ID and secret). In a test workflow, add the step with Read, then a private note (after an approval), and confirm the note shows on the ticket or conversation and the customer got nothing. Then add a tag and confirm the existing tags are kept. Try a wrong ticket number and a wrong secret and expect plain messages.
13. **Billing.** With Paystack test keys: (a) as a plain member, open Plans and billing and press Upgrade: expect the "Only an owner or admin" message. (b) As an owner, press Upgrade to Pro and pay with a Paystack test card. You should land back on the Billing page with "We are confirming your payment", then "Your plan is now active" within about 30 seconds, and the premium templates unlock. (c) In Paystack, cancel the subscription: the plan stays Pro until the paid period ends. (d) In Supabase set that organization's `current_period_end` to yesterday, open Templates or Billing: it drops to Free and a premium template is locked again. (e) Set an organization's plan to `pro` by hand with no subscription: it keeps Pro limits.
14. **Plan limits.** On a Free organization: turn on 3 workflows, then try a 4th (expect the plain "allows 3 active workflows" message). Run a workflow 100 times in a month (or lower the cap temporarily) and confirm a webhook gets a 402, a manual run is refused, and a scheduled run is skipped. Use an AI step until the monthly AI tokens are used and confirm the plain message, and that the Billing page bar shows it.
15. **Failure cases.** Run a sheet step with a connection that has no access to that sheet (expect a plain error, not a crash), and with a wrong tab name.

## 4. What to send back

For each failure: the template name, the step that failed, the message shown in the run log, and the time. That is enough to fix it.
