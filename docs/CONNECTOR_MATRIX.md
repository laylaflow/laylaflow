# Connector capability matrix

Generated from the production modules by `scripts/generate-connector-matrix.ts` — never edit by hand.
The conformance harness (`src/__tests__/215-connector-conformance.test.ts`) fails CI when this file
no longer matches the code, so the matrix cannot rot.

Integrations: **120** · Operations: **668** · Polling-trigger integrations: **65**

Legend: **ops** = catalog operations (runtime = executed by the connector registry, inline = adapter in `integration-manager.ts` or engine-native); **polling** = canonical event-trigger event; **webhook** = additional webhook-delivered triggers; **probe** = credential test-connection probe.

| Integration | Category | Auth | Ops (rt/inline) | Polling trigger | Webhook triggers | Probe | Premium |
|---|---|---|---|---|---|---|---|
| Plaid (`plaid`) | accounting | api_key | 8 (8/0) | new_transaction | — | yes |  |
| QuickBooks (`quickbooks`) | accounting | oauth2 | 6 (6/0) | — | — | yes |  |
| Wise (`wise`) | accounting | api_key | 7 (7/0) | new_transfer | — | yes |  |
| Xero (`xero`) | accounting | oauth2 | 6 (6/0) | — | — | yes |  |
| Zoho Books (`zoho_books`) | accounting | oauth2 | 4 (4/0) | — | — | yes |  |
| Anthropic Claude (`anthropic`) | ai | api_key | 1 (0/1: message) | — | — | NO |  |
| OpenAI (`openai`) | ai | api_key | 4 (3/1: chat_completion) | — | — | yes |  |
| Amplitude (`amplitude`) | analytics | basic_auth | 5 (5/0) | new_event | — | yes |  |
| Google Analytics 4 (`google_analytics_4`) | analytics | oauth2 | 5 (5/0) | new_report_row | — | yes |  |
| Mixpanel (`mixpanel`) | analytics | basic_auth | 6 (6/0) | new_event | — | yes |  |
| PostHog (`posthog`) | analytics | api_key | 10 (10/0) | new_event | — | yes |  |
| Segment (`segment`) | analytics | bearer_token | 5 (5/0) | new_destination | — | yes |  |
| Aircall (`aircall`) | communication | basic_auth | 8 (8/0) | new_call | — | yes |  |
| Freshdesk (`freshdesk`) | communication | api_key | 2 (2/0) | — | — | yes |  |
| Freshdesk Tickets (`freshdesk_tickets`) | communication | api_key | 7 (7/0) | new_event | — | yes |  |
| Front (`front`) | communication | api_key, bearer_token | 8 (8/0) | new_conversation | — | yes |  |
| Gmail (`gmail`) | communication | oauth2 | 7 (7/0) | new_email | — | yes |  |
| Google Calendar (`google_calendar`) | communication | oauth2 | 6 (6/0) | new_event | — | yes |  |
| Help Scout (`helpscout`) | communication | basic_auth | 2 (2/0) | — | — | yes |  |
| Microsoft Outlook (`outlook`) | communication | oauth2 | 5 (5/0) | — | — | yes |  |
| RingCentral (`ringcentral`) | communication | bearer_token | 6 (6/0) | new_call | — | yes |  |
| Twilio (`twilio`) | communication | api_key, basic_auth | 4 (4/0) | — | incoming_sms | yes |  |
| Twilio Voice (`twilio_voice`) | communication | basic_auth | 6 (6/0) | — | — | yes |  |
| Zendesk (`zendesk`) | communication | basic_auth, api_key | 6 (6/0) | new_ticket | — | yes |  |
| Zoom (`zoom`) | communication | oauth2 | 5 (5/0) | — | — | yes |  |
| Close CRM (`close_crm`) | crm | api_key | 8 (8/0) | new_lead | — | yes |  |
| Copper CRM (`copper_crm`) | crm | basic_auth | 8 (8/0) | — | — | yes |  |
| HubSpot (`hubspot`) | crm | api_key, oauth2 | 4 (4/0) | — | deal_stage_changed | yes | yes |
| HubSpot Deals (`hubspot_deals`) | crm | bearer_token | 7 (7/0) | new_deal | — | yes |  |
| Intercom (`intercom`) | crm | oauth2, api_key | 6 (6/0) | new_conversation | — | yes |  |
| Outreach (`outreach`) | crm | bearer_token | 8 (8/0) | new_prospect | — | yes |  |
| Pipedrive (`pipedrive`) | crm | api_key | 7 (7/0) | new_deal | — | yes |  |
| Salesforce (`salesforce`) | crm | oauth2 | 4 (4/0) | — | record_created | yes | yes |
| Zoho CRM (`zoho_crm`) | crm | oauth2 | 6 (6/0) | — | — | yes |  |
| Airtable (`airtable`) | database | api_key | 4 (4/0) | — | record_created | yes |  |
| Google Sheets (`google_sheets`) | database | oauth2 | 4 (4/0) | new_row | row_updated | yes |  |
| Supabase (`supabase`) | database | api_key | 6 (6/0) | new_row | — | yes |  |
| GitHub (`github`) | developer | bearer_token | 6 (6/0) | new_issue | push, pull_request | yes |  |
| GitLab (`gitlab`) | developer | bearer_token | 8 (8/0) | new_merge_request | — | yes |  |
| Jira (`jira`) | developer | basic_auth | 5 (5/0) | new_issue | — | yes |  |
| Linear (`linear`) | developer | api_key | 5 (5/0) | new_issue | — | yes |  |
| Sentry (`sentry`) | developer | api_key | 6 (6/0) | new_unresolved_issue | — | yes |  |
| Split (`split`) | developer | api_key | 7 (7/0) | new_event | — | yes |  |
| Vercel (`vercel`) | developer | bearer_token | 8 (8/0) | new_deployment | — | yes |  |
| BigCommerce (`bigcommerce`) | ecommerce | bearer_token | 6 (6/0) | new_order | — | yes |  |
| PayPal (`paypal`) | ecommerce | api_key | 6 (6/0) | — | — | yes |  |
| Razorpay (`razorpay`) | ecommerce | api_key | 6 (6/0) | — | — | yes |  |
| Shopify (`shopify`) | ecommerce | api_key | 7 (7/0) | — | order_created | yes |  |
| Square (`square`) | ecommerce | oauth2, api_key | 7 (7/0) | — | — | yes |  |
| Stripe Billing (`stripe_billing`) | ecommerce | bearer_token | 8 (8/0) | new_subscription | — | yes |  |
| Webflow (`webflow`) | ecommerce | bearer_token | 8 (8/0) | new_collection_item | — | yes |  |
| WooCommerce (`woocommerce`) | ecommerce | basic_auth | 6 (6/0) | new_order | — | yes |  |
| ActiveCampaign (`activecampaign`) | marketing | api_key | 5 (5/0) | — | — | yes |  |
| Brevo (`brevo`) | marketing | api_key | 6 (6/0) | — | — | yes |  |
| Constant Contact (`constant_contact`) | marketing | oauth2 | 6 (6/0) | — | — | yes |  |
| ConvertKit (`convertkit`) | marketing | api_key | 6 (6/0) | new_subscriber | — | yes |  |
| Customer.io (`customer_io`) | marketing | basic_auth | 7 (7/0) | new_event | — | yes |  |
| GetResponse (`getresponse`) | marketing | api_key | 8 (8/0) | new_subscriber | — | yes |  |
| Iterable (`iterable`) | marketing | api_key | 8 (8/0) | new_list | — | yes |  |
| Klaviyo (`klaviyo`) | marketing | api_key | 4 (4/0) | new_profile | — | yes |  |
| Mailchimp (`mailchimp`) | marketing | api_key | 4 (4/0) | new_subscriber | — | yes |  |
| MailerLite (`mailerlite`) | marketing | api_key | 6 (6/0) | new_subscriber | — | yes |  |
| Mailgun (`mailgun`) | marketing | api_key | 5 (5/0) | new_event | — | yes |  |
| Omnisend (`omnisend`) | marketing | api_key | 8 (8/0) | — | — | yes |  |
| Postmark (`postmark`) | marketing | api_key | 5 (5/0) | new_bounce | — | yes |  |
| SendGrid (`sendgrid`) | marketing | api_key | 2 (2/0) | — | — | yes |  |
| Attentive (`attentive`) | messaging | api_key, oauth2, bearer_token | 3 (3/0) | new_subscriber | — | yes |  |
| Discord (`discord`) | messaging | api_key | 5 (5/0) | new_message | — | yes |  |
| OneSignal (`onesignal`) | messaging | api_key | 6 (6/0) | — | — | yes |  |
| Podium (`podium`) | messaging | oauth2, bearer_token | 10 (10/0) | new_message | — | yes |  |
| Slack (`slack`) | messaging | oauth2 | 8 (7/1: send_message) | new_message | — | yes |  |
| Microsoft Teams (`teams`) | messaging | oauth2, bearer_token | 5 (5/0) | — | new_message | yes |  |
| Telegram Bot (`telegram`) | messaging | api_key | 5 (5/0) | new_message | — | yes |  |
| WhatsApp Business (`whatsapp`) | messaging | api_key | 4 (4/0) | — | — | yes |  |
| Aha! (`aha`) | productivity | bearer_token | 7 (7/0) | — | — | yes |  |
| Asana (`asana`) | productivity | api_key | 4 (4/0) | new_task | — | yes |  |
| BambooHR (`bamboohr`) | productivity | api_key | 6 (6/0) | new_employee | — | yes |  |
| Basecamp (`basecamp`) | productivity | oauth2 | 6 (6/0) | new_todo | — | yes |  |
| ClickUp (`clickup`) | productivity | api_key | 4 (4/0) | new_task | — | yes |  |
| Coda (`coda`) | productivity | bearer_token | 7 (7/0) | new_row | — | yes |  |
| Deel (`deel`) | productivity | bearer_token | 7 (7/0) | — | — | yes |  |
| DocuSign (`docusign`) | productivity | oauth2 | 6 (6/0) | new_envelope | — | yes |  |
| GoToWebinar (`gotowebinar`) | productivity | bearer_token | 6 (6/0) | — | — | yes |  |
| Greenhouse (`greenhouse`) | productivity | api_key, oauth2 | 6 (6/0) | new_candidate | — | yes |  |
| Gusto (`gusto`) | productivity | oauth2 | 7 (7/0) | — | — | yes |  |
| Lever (`lever`) | productivity | oauth2 | 6 (6/0) | new_candidate | — | yes |  |
| Linear Projects (`linear_projects`) | productivity | api_key | 6 (6/0) | new_task | — | yes |  |
| Miro (`miro`) | productivity | oauth2 | 7 (7/0) | new_page | — | yes |  |
| Monday.com (`monday`) | productivity | oauth2, api_key | 8 (8/0) | new_item | — | yes |  |
| Monday.com Updates (`monday_updates`) | productivity | api_key, oauth2 | 4 (4/0) | new_update | — | yes |  |
| Notion Databases (`notion_databases`) | productivity | bearer_token, api_key | 6 (6/0) | new_page | — | yes |  |
| PandaDoc (`pandadoc`) | productivity | api_key | 7 (7/0) | — | — | yes |  |
| Personio (`personio`) | productivity | api_key | 6 (6/0) | — | — | yes |  |
| Smartsheet (`smartsheet`) | productivity | bearer_token | 6 (6/0) | new_row | — | yes |  |
| Trello (`trello`) | productivity | api_key | 4 (4/0) | new_card | — | yes |  |
| Workable (`workable`) | productivity | bearer_token | 5 (5/0) | — | — | yes |  |
| Box (`box`) | storage | oauth2 | 6 (6/0) | new_file | — | yes |  |
| Cloudinary (`cloudinary`) | storage | basic_auth | 5 (5/0) | — | — | yes |  |
| Dropbox (`dropbox`) | storage | oauth2 | 4 (4/0) | — | — | yes |  |
| Google Drive (`google_drive`) | storage | oauth2 | 5 (5/0) | — | — | yes |  |
| AWS S3 (`s3`) | storage | api_key | 4 (4/0) | — | — | yes |  |
| Calendly (`calendly`) | utility | api_key | 6 (6/0) | new_invitee | invitee_created | yes |  |
| Eventbrite (`eventbrite`) | utility | api_key | 5 (5/0) | — | order_placed | yes |  |
| Facebook Lead Ads (`facebook_lead_ads`) | utility | bearer_token, api_key | 4 (4/0) | — | — | yes |  |
| Flutterwave (`flutterwave`) | utility | api_key | 6 (6/0) | — | charge_completed | yes |  |
| Google Forms (`google_forms`) | utility | oauth2 | 3 (3/0) | — | form_submitted | yes |  |
| HTTP Request (`http_request`) | utility | bearer_token, api_key, basic_auth | 1 (0/1: request) | — | webhook | NO |  |
| Instagram (`instagram`) | utility | bearer_token, api_key | 4 (4/0) | — | — | yes |  |
| LinkedIn (`linkedin`) | utility | bearer_token, oauth2 | 3 (3/0) | — | — | yes |  |
| Luma (`luma`) | utility | api_key | 4 (4/0) | — | — | yes |  |
| M-Pesa (`mpesa`) | utility | api_key, basic_auth | 4 (4/0) | — | stk_callback | yes |  |
| Notion (`notion`) | utility | oauth2, bearer_token, api_key | 4 (4/0) | new_page | page_updated | yes |  |
| Paystack (`paystack`) | utility | api_key | 6 (6/0) | — | charge_success | yes |  |
| Reddit (`reddit`) | utility | basic_auth | 3 (3/0) | — | — | yes |  |
| Stripe (`stripe`) | utility | api_key | 4 (4/0) | — | payment_succeeded | yes |  |
| TikTok (`tiktok`) | utility | bearer_token, oauth2 | 3 (3/0) | — | — | yes |  |
| Todoist (`todoist`) | utility | api_key | 5 (5/0) | new_task | — | yes |  |
| Typeform (`typeform`) | utility | api_key | 4 (4/0) | — | form_submitted | yes |  |
| X (Twitter) (`x`) | utility | bearer_token, oauth2 | 4 (4/0) | — | — | yes |  |
| YouTube (`youtube`) | utility | oauth2 | 4 (4/0) | — | — | yes |  |
