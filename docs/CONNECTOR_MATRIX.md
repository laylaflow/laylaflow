# Connector capability matrix

Generated from the production modules by `scripts/generate-connector-matrix.ts` — never edit by hand.
The conformance harness (`src/__tests__/215-connector-conformance.test.ts`) fails CI when this file
no longer matches the code, so the matrix cannot rot.

Integrations: **111** · Operations: **585** · Polling-trigger integrations: **37**

Legend: **ops** = catalog operations (runtime = executed by the connector registry, inline = adapter in `integration-manager.ts` or engine-native); **polling** = canonical event-trigger event; **webhook** = additional webhook-delivered triggers; **probe** = credential test-connection probe.

| Integration | Category | Auth | Ops (rt/inline) | Polling trigger | Webhook triggers | Probe | Premium |
|---|---|---|---|---|---|---|---|
| QuickBooks (`quickbooks`) | accounting | oauth2 | 6 (6/0) | — | — | yes |  |
| Xero (`xero`) | accounting | oauth2 | 6 (6/0) | — | — | yes |  |
| Plaid (`plaid`) | accounting | api_key | 8 (8/0) | new_transaction | — | yes |  |
| Wise (`wise`) | accounting | api_key | 7 (7/0) | new_transfer | — | yes |  |
| Zoho Books (`zoho_books`) | accounting | oauth2 | 4 (4/0) | — | — | yes |  |
| OpenAI (`openai`) | ai | api_key | 4 (3/1: chat_completion) | — | — | yes |  |
| Anthropic Claude (`anthropic`) | ai | api_key | 1 (0/1: message) | — | — | NO |  |
| Amplitude (`amplitude`) | analytics | basic_auth | 5 (5/0) | new_event | — | yes |  |
| Mixpanel (`mixpanel`) | analytics | basic_auth | 6 (6/0) | new_event | — | yes |  |
| Google Analytics 4 (`google_analytics_4`) | analytics | oauth2 | 5 (5/0) | new_report_row | — | yes |  |
| Segment (`segment`) | analytics | bearer_token | 5 (5/0) | — | — | yes |  |
| PostHog (`posthog`) | analytics | api_key | 4 (4/0) | — | — | yes |  |
| Aircall (`aircall`) | communication | basic_auth | 8 (8/0) | — | — | yes |  |
| Gmail (`gmail`) | communication | oauth2 | 2 (2/0) | new_email | — | yes |  |
| Google Calendar (`google_calendar`) | communication | oauth2 | 1 (1/0) | — | — | yes |  |
| Zendesk (`zendesk`) | communication | basic_auth, api_key | 2 (2/0) | — | — | yes |  |
| Freshdesk (`freshdesk`) | communication | api_key | 2 (2/0) | — | — | yes |  |
| Help Scout (`helpscout`) | communication | basic_auth | 2 (2/0) | — | — | yes |  |
| Twilio (`twilio`) | communication | api_key, basic_auth | 4 (4/0) | — | incoming_sms | yes |  |
| Zoom (`zoom`) | communication | oauth2 | 5 (5/0) | — | — | yes |  |
| Twilio Voice (`twilio_voice`) | communication | basic_auth | 6 (6/0) | — | — | yes |  |
| RingCentral (`ringcentral`) | communication | bearer_token | 6 (6/0) | — | — | yes |  |
| Microsoft Outlook (`outlook`) | communication | oauth2 | 5 (5/0) | — | — | yes |  |
| Copper CRM (`copper_crm`) | crm | basic_auth | 8 (8/0) | — | — | yes |  |
| Close CRM (`close_crm`) | crm | api_key | 8 (8/0) | — | — | yes |  |
| HubSpot (`hubspot`) | crm | api_key, oauth2 | 4 (4/0) | — | deal_stage_changed | yes | yes |
| Salesforce (`salesforce`) | crm | oauth2 | 4 (4/0) | — | record_created | yes | yes |
| Pipedrive (`pipedrive`) | crm | api_key | 7 (7/0) | new_deal | — | yes |  |
| Zoho CRM (`zoho_crm`) | crm | oauth2 | 6 (6/0) | — | — | yes |  |
| Intercom (`intercom`) | crm | oauth2, api_key | 6 (6/0) | new_conversation | — | yes |  |
| Outreach (`outreach`) | crm | bearer_token | 8 (8/0) | — | — | yes |  |
| Airtable (`airtable`) | database | api_key | 4 (4/0) | — | record_created | yes |  |
| Google Sheets (`google_sheets`) | database | oauth2 | 4 (4/0) | new_row | row_updated | yes |  |
| Supabase (`supabase`) | database | api_key | 6 (6/0) | — | — | yes |  |
| Jira (`jira`) | developer | basic_auth | 5 (5/0) | new_issue | — | yes |  |
| Linear (`linear`) | developer | api_key | 5 (5/0) | new_issue | — | yes |  |
| GitHub (`github`) | developer | bearer_token | 6 (6/0) | new_issue | push, pull_request | yes |  |
| Sentry (`sentry`) | developer | api_key | 6 (6/0) | new_unresolved_issue | — | yes |  |
| GitLab (`gitlab`) | developer | bearer_token | 8 (8/0) | new_merge_request | — | yes |  |
| Vercel (`vercel`) | developer | bearer_token | 8 (8/0) | new_deployment | — | yes |  |
| BigCommerce (`bigcommerce`) | ecommerce | bearer_token | 6 (6/0) | — | — | yes |  |
| Shopify (`shopify`) | ecommerce | api_key | 7 (7/0) | — | order_created | yes |  |
| PayPal (`paypal`) | ecommerce | api_key | 6 (6/0) | — | — | yes |  |
| Razorpay (`razorpay`) | ecommerce | api_key | 6 (6/0) | — | — | yes |  |
| Square (`square`) | ecommerce | oauth2, api_key | 7 (7/0) | — | — | yes |  |
| WooCommerce (`woocommerce`) | ecommerce | basic_auth | 6 (6/0) | new_order | — | yes |  |
| Stripe Billing (`stripe_billing`) | ecommerce | bearer_token | 8 (8/0) | — | — | yes |  |
| Webflow (`webflow`) | ecommerce | bearer_token | 8 (8/0) | — | — | yes |  |
| GetResponse (`getresponse`) | marketing | api_key | 8 (8/0) | — | — | yes |  |
| Iterable (`iterable`) | marketing | api_key | 8 (8/0) | — | — | yes |  |
| Customer.io (`customer_io`) | marketing | basic_auth | 7 (7/0) | — | — | yes |  |
| MailerLite (`mailerlite`) | marketing | api_key | 6 (6/0) | — | — | yes |  |
| Mailgun (`mailgun`) | marketing | api_key | 5 (5/0) | new_event | — | yes |  |
| Constant Contact (`constant_contact`) | marketing | oauth2 | 6 (6/0) | — | — | yes |  |
| Brevo (`brevo`) | marketing | api_key | 6 (6/0) | — | — | yes |  |
| ConvertKit (`convertkit`) | marketing | api_key | 6 (6/0) | new_subscriber | — | yes |  |
| ActiveCampaign (`activecampaign`) | marketing | api_key | 5 (5/0) | — | — | yes |  |
| Klaviyo (`klaviyo`) | marketing | api_key | 4 (4/0) | new_profile | — | yes |  |
| Mailchimp (`mailchimp`) | marketing | api_key | 4 (4/0) | new_subscriber | — | yes |  |
| SendGrid (`sendgrid`) | marketing | api_key | 2 (2/0) | — | — | yes |  |
| Postmark (`postmark`) | marketing | api_key | 5 (5/0) | new_bounce | — | yes |  |
| Omnisend (`omnisend`) | marketing | api_key | 8 (8/0) | — | — | yes |  |
| Discord (`discord`) | messaging | api_key | 5 (5/0) | new_message | — | yes |  |
| Slack (`slack`) | messaging | oauth2 | 3 (2/1: send_message) | — | new_message | yes |  |
| Microsoft Teams (`teams`) | messaging | oauth2, bearer_token | 5 (5/0) | — | new_message | yes |  |
| Telegram Bot (`telegram`) | messaging | api_key | 5 (5/0) | new_message | — | yes |  |
| OneSignal (`onesignal`) | messaging | api_key | 6 (6/0) | — | — | yes |  |
| WhatsApp Business (`whatsapp`) | messaging | api_key | 4 (4/0) | — | — | yes |  |
| Aha! (`aha`) | productivity | bearer_token | 7 (7/0) | — | — | yes |  |
| PandaDoc (`pandadoc`) | productivity | api_key | 7 (7/0) | — | — | yes |  |
| GoToWebinar (`gotowebinar`) | productivity | bearer_token | 6 (6/0) | — | — | yes |  |
| Coda (`coda`) | productivity | bearer_token | 7 (7/0) | — | — | yes |  |
| Personio (`personio`) | productivity | api_key | 6 (6/0) | — | — | yes |  |
| Deel (`deel`) | productivity | bearer_token | 7 (7/0) | — | — | yes |  |
| Miro (`miro`) | productivity | oauth2 | 7 (7/0) | new_page | — | yes |  |
| DocuSign (`docusign`) | productivity | oauth2 | 6 (6/0) | new_envelope | — | yes |  |
| Monday.com (`monday`) | productivity | oauth2, api_key | 8 (8/0) | new_item | — | yes |  |
| Gusto (`gusto`) | productivity | oauth2 | 7 (7/0) | — | — | yes |  |
| BambooHR (`bamboohr`) | productivity | api_key | 6 (6/0) | new_employee | — | yes |  |
| Lever (`lever`) | productivity | oauth2 | 6 (6/0) | new_candidate | — | yes |  |
| Greenhouse (`greenhouse`) | productivity | api_key, oauth2 | 6 (6/0) | new_candidate | — | yes |  |
| Basecamp (`basecamp`) | productivity | oauth2 | 6 (6/0) | new_todo | — | yes |  |
| ClickUp (`clickup`) | productivity | api_key | 4 (4/0) | new_task | — | yes |  |
| Asana (`asana`) | productivity | api_key | 4 (4/0) | new_task | — | yes |  |
| Trello (`trello`) | productivity | api_key | 4 (4/0) | new_card | — | yes |  |
| Workable (`workable`) | productivity | bearer_token | 5 (5/0) | — | — | yes |  |
| Smartsheet (`smartsheet`) | productivity | bearer_token | 6 (6/0) | — | — | yes |  |
| Cloudinary (`cloudinary`) | storage | basic_auth | 5 (5/0) | — | — | yes |  |
| Box (`box`) | storage | oauth2 | 6 (6/0) | new_file | — | yes |  |
| Google Drive (`google_drive`) | storage | oauth2 | 5 (5/0) | — | — | yes |  |
| AWS S3 (`s3`) | storage | api_key | 4 (4/0) | — | — | yes |  |
| Dropbox (`dropbox`) | storage | oauth2 | 4 (4/0) | — | — | yes |  |
| TikTok (`tiktok`) | utility | bearer_token, oauth2 | 3 (3/0) | — | — | yes |  |
| Facebook Lead Ads (`facebook_lead_ads`) | utility | bearer_token, api_key | 4 (4/0) | — | — | yes |  |
| Instagram (`instagram`) | utility | bearer_token, api_key | 4 (4/0) | — | — | yes |  |
| LinkedIn (`linkedin`) | utility | bearer_token, oauth2 | 3 (3/0) | — | — | yes |  |
| Reddit (`reddit`) | utility | basic_auth | 3 (3/0) | — | — | yes |  |
| Luma (`luma`) | utility | api_key | 4 (4/0) | — | — | yes |  |
| Eventbrite (`eventbrite`) | utility | api_key | 5 (5/0) | — | order_placed | yes |  |
| Todoist (`todoist`) | utility | api_key | 5 (5/0) | new_task | — | yes |  |
| Google Forms (`google_forms`) | utility | oauth2 | 3 (3/0) | — | form_submitted | yes |  |
| Typeform (`typeform`) | utility | api_key | 4 (4/0) | — | form_submitted | yes |  |
| Calendly (`calendly`) | utility | api_key | 6 (6/0) | new_invitee | invitee_created | yes |  |
| M-Pesa (`mpesa`) | utility | api_key, basic_auth | 4 (4/0) | — | stk_callback | yes |  |
| Flutterwave (`flutterwave`) | utility | api_key | 6 (6/0) | — | charge_completed | yes |  |
| Paystack (`paystack`) | utility | api_key | 6 (6/0) | — | charge_success | yes |  |
| Notion (`notion`) | utility | oauth2 | 4 (4/0) | new_page | page_updated | yes |  |
| Stripe (`stripe`) | utility | api_key | 4 (4/0) | — | payment_succeeded | yes |  |
| HTTP Request (`http_request`) | utility | bearer_token, api_key, basic_auth | 1 (0/1: request) | — | webhook | NO |  |
| X (Twitter) (`x`) | utility | bearer_token, oauth2 | 4 (4/0) | — | — | yes |  |
| YouTube (`youtube`) | utility | oauth2 | 4 (4/0) | — | — | yes |  |
