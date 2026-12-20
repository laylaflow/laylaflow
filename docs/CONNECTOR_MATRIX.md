# Connector capability matrix

Generated from the production modules by `scripts/generate-connector-matrix.ts` — never edit by hand.
The conformance harness (`src/__tests__/215-connector-conformance.test.ts`) fails CI when this file
no longer matches the code, so the matrix cannot rot.

Integrations: **213** · Operations: **998** · Polling-trigger integrations: **98**
Verified against the real provider: **0 of 213**. Everything else is built from provider documentation and tested against recorded responses only; see `src/services/connector-live-verification.ts`.

Legend: **ops** = catalog operations (runtime = executed by the connector registry, inline = adapter in `integration-manager.ts` or engine-native); **polling** = canonical event-trigger event; **webhook** = additional webhook-delivered triggers; **probe** = credential test-connection probe.

| Integration | Category | Auth | Ops (rt/inline) | Polling trigger | Webhook triggers | Probe | Premium | Live verified |
|---|---|---|---|---|---|---|---|---|
| Avalara (`avalara`) | accounting | api_key, bearer_token | 3 (3/0) | — | — | yes |  | no |
| Brex (`brex`) | accounting | api_key, bearer_token | 3 (3/0) | — | — | yes |  | no |
| Chargebee (`chargebee`) | accounting | basic_auth | 4 (4/0) | new_subscription | — | yes |  | no |
| Chargify (`chargify`) | accounting | api_key | 3 (3/0) | — | — | yes |  | no |
| Plaid (`plaid`) | accounting | api_key | 8 (8/0) | new_transaction | — | yes |  | no |
| QuickBooks (`quickbooks`) | accounting | oauth2 | 6 (6/0) | new_invoice | — | yes |  | no |
| QuickBooks Extra (`quickbooks_extra`) | accounting | api_key, bearer_token | 3 (3/0) | — | — | NO |  | no |
| Ramp (`ramp`) | accounting | api_key, bearer_token | 3 (3/0) | — | — | yes |  | no |
| Recurly (`recurly`) | accounting | api_key | 4 (4/0) | — | — | yes |  | no |
| Splitwise (`splitwise`) | accounting | api_key, bearer_token | 3 (3/0) | — | — | yes |  | no |
| TaxJar (`taxjar`) | accounting | api_key, bearer_token | 3 (3/0) | — | — | yes |  | no |
| Wise (`wise`) | accounting | api_key | 7 (7/0) | new_transfer | — | yes |  | no |
| Xero (`xero`) | accounting | oauth2 | 6 (6/0) | new_or_updated_invoice | — | yes |  | no |
| Zoho Books (`zoho_books`) | accounting | bearer_token | 4 (4/0) | — | — | yes |  | no |
| Anthropic Claude (`anthropic`) | ai | api_key | 1 (0/1: message) | — | — | NO |  | no |
| OpenAI (`openai`) | ai | api_key | 4 (3/1: chat_completion) | — | — | yes |  | no |
| OpenRouter (your own key) (`openrouter`) | ai | api_key | 0 (0/0) | — | — | NO |  | no |
| Amplitude (`amplitude`) | analytics | basic_auth | 5 (5/0) | new_event | — | yes |  | no |
| Amplitude Extra (`amplitude_extra`) | analytics | api_key | 2 (2/0) | — | — | NO |  | no |
| Datadog (`datadog`) | analytics | api_key | 3 (3/0) | — | — | yes |  | no |
| Google Analytics 4 (`google_analytics_4`) | analytics | bearer_token | 5 (5/0) | new_report_row | — | yes |  | no |
| Mixpanel (`mixpanel`) | analytics | basic_auth | 6 (6/0) | new_event | — | yes |  | no |
| Mixpanel Extra (`mixpanel_extra`) | analytics | api_key | 2 (2/0) | — | — | NO |  | no |
| New Relic (`new_relic`) | analytics | api_key | 3 (3/0) | — | — | yes |  | no |
| PostHog (`posthog`) | analytics | api_key | 10 (10/0) | new_event | — | yes |  | no |
| Segment (`segment`) | analytics | bearer_token | 5 (5/0) | new_destination | — | yes |  | no |
| Aircall (`aircall`) | communication | basic_auth | 8 (8/0) | new_call | — | yes |  | no |
| Crisp (`crisp`) | communication | api_key, bearer_token | 3 (3/0) | — | — | NO |  | no |
| Crisp Extra (`crisp_extra`) | communication | api_key, bearer_token | 2 (2/0) | — | — | NO |  | no |
| Freshdesk (`freshdesk`) | communication | api_key | 2 (2/0) | — | — | yes |  | no |
| Freshdesk Extra (`freshdesk_extra`) | communication | api_key | 3 (3/0) | — | — | NO |  | no |
| Freshdesk Tickets (`freshdesk_tickets`) | communication | api_key | 7 (7/0) | new_event | — | yes |  | no |
| Front (`front`) | communication | api_key, bearer_token | 8 (8/0) | new_conversation | — | yes |  | no |
| Gmail (`gmail`) | communication | oauth2 | 7 (7/0) | new_email | — | yes |  | no |
| Google Calendar (`google_calendar`) | communication | oauth2 | 6 (6/0) | new_event | — | yes |  | no |
| Google Meet (`google_meet`) | communication | api_key, bearer_token | 2 (2/0) | — | — | yes |  | no |
| Help Scout (`helpscout`) | communication | basic_auth | 2 (2/0) | — | — | yes |  | no |
| Microsoft Outlook (`outlook`) | communication | oauth2 | 5 (5/0) | new_email | — | yes |  | no |
| RingCentral (`ringcentral`) | communication | bearer_token | 6 (6/0) | new_call | — | yes |  | no |
| Twilio (`twilio`) | communication | api_key, basic_auth | 4 (4/0) | new_message | incoming_sms | yes |  | no |
| Twilio Extra (`twilio_extra`) | communication | api_key | 3 (3/0) | — | — | NO |  | no |
| Twilio Voice (`twilio_voice`) | communication | basic_auth | 6 (6/0) | — | — | yes |  | no |
| Zendesk (`zendesk`) | communication | basic_auth, api_key | 6 (6/0) | new_ticket | — | yes |  | no |
| Zoom (`zoom`) | communication | oauth2 | 5 (5/0) | new_recording | — | yes |  | no |
| Capsule CRM (`capsule_crm`) | crm | api_key, bearer_token | 3 (3/0) | — | — | yes |  | no |
| Close CRM (`close_crm`) | crm | api_key | 8 (8/0) | new_lead | — | yes |  | no |
| Close CRM Extra (`close_crm_extra`) | crm | api_key | 3 (3/0) | — | — | NO |  | no |
| Copper CRM (`copper_crm`) | crm | basic_auth | 8 (8/0) | — | — | yes |  | no |
| GoHighLevel (`gohighlevel`) | crm | api_key, bearer_token | 4 (4/0) | — | — | yes |  | no |
| HubSpot (`hubspot`) | crm | api_key, oauth2 | 4 (4/0) | new_contact | deal_stage_changed | yes | yes | no |
| HubSpot Deals (`hubspot_deals`) | crm | bearer_token | 7 (7/0) | new_deal | — | yes |  | no |
| Insightly (`insightly`) | crm | api_key | 3 (3/0) | — | — | yes |  | no |
| Intercom (`intercom`) | crm | oauth2, api_key | 6 (6/0) | new_conversation | — | yes |  | no |
| Keap (`keap`) | crm | api_key, bearer_token | 4 (4/0) | — | — | yes |  | no |
| Odoo (`odoo`) | crm | basic_auth | 4 (4/0) | — | — | yes |  | no |
| Ontraport (`ontraport`) | crm | api_key | 3 (3/0) | — | — | yes |  | no |
| Outreach (`outreach`) | crm | bearer_token | 8 (8/0) | new_prospect | — | yes |  | no |
| Pipedrive (`pipedrive`) | crm | api_key | 7 (7/0) | new_deal | — | yes |  | no |
| Pipedrive Extra (`pipedrive_extra`) | crm | api_key | 4 (4/0) | — | — | NO |  | no |
| Salesforce (`salesforce`) | crm | oauth2 | 4 (4/0) | new_lead | record_created | yes | yes | no |
| Zoho CRM (`zoho_crm`) | crm | oauth2 | 6 (6/0) | new_lead | — | yes |  | no |
| Airtable (`airtable`) | database | api_key | 4 (4/0) | new_record | record_created | yes |  | no |
| Baserow (`baserow`) | database | api_key, bearer_token | 3 (3/0) | — | — | yes |  | no |
| Google Sheets (`google_sheets`) | database | oauth2 | 4 (4/0) | new_row | row_updated | yes |  | no |
| MySQL (`mysql`) | database | api_key | 3 (3/0) | — | — | yes |  | no |
| NocoDB (`nocodb`) | database | api_key, bearer_token | 3 (3/0) | — | — | yes |  | no |
| Postgres (`postgres`) | database | api_key | 3 (3/0) | — | — | yes |  | no |
| Redis (`redis`) | database | api_key | 4 (4/0) | — | — | yes |  | no |
| Supabase (`supabase`) | database | api_key | 6 (6/0) | new_row | — | yes |  | no |
| Supabase Extra (`supabase_extra`) | database | api_key | 2 (2/0) | — | — | NO |  | no |
| Generic API Proxy (`api_proxy`) | developer | api_key, bearer_token | 2 (2/0) | — | — | NO |  | no |
| Bitbucket (`bitbucket`) | developer | api_key, bearer_token | 4 (4/0) | — | — | yes |  | no |
| CircleCI (`circle_ci`) | developer | api_key | 3 (3/0) | — | — | yes |  | no |
| Cloudflare (`cloudflare`) | developer | api_key | 6 (6/0) | — | — | yes |  | no |
| Docker Hub (`docker_hub`) | developer | api_key, bearer_token | 3 (3/0) | — | — | yes |  | no |
| GitHub (`github`) | developer | bearer_token | 6 (6/0) | new_issue | push, pull_request | yes |  | no |
| GitLab (`gitlab`) | developer | bearer_token | 8 (8/0) | new_merge_request | — | yes |  | no |
| Jenkins (`jenkins`) | developer | basic_auth | 3 (3/0) | — | — | yes |  | no |
| Jira (`jira`) | developer | basic_auth | 5 (5/0) | new_issue | — | yes |  | no |
| Linear (`linear`) | developer | api_key | 5 (5/0) | new_issue | — | yes |  | no |
| PagerDuty (`pagerduty`) | developer | api_key | 4 (4/0) | — | — | yes |  | no |
| Sentry (`sentry`) | developer | api_key | 6 (6/0) | new_unresolved_issue | — | yes |  | no |
| Sentry Extra (`sentry_extra`) | developer | api_key, bearer_token | 3 (3/0) | — | — | NO |  | no |
| Split (`split`) | developer | api_key | 7 (7/0) | new_event | — | yes |  | no |
| Statuspage (`statuspage`) | developer | api_key | 4 (4/0) | — | — | yes |  | no |
| Vercel (`vercel`) | developer | bearer_token | 8 (8/0) | new_deployment | — | yes |  | no |
| Vercel Extra (`vercel_extra`) | developer | api_key, bearer_token | 3 (3/0) | — | — | NO |  | no |
| BigCommerce (`bigcommerce`) | ecommerce | bearer_token | 6 (6/0) | new_order | — | yes |  | no |
| Etsy (`etsy`) | ecommerce | api_key | 3 (3/0) | — | — | yes |  | no |
| Magento (`magento`) | ecommerce | api_key, bearer_token | 3 (3/0) | — | — | yes |  | no |
| Monnify (`monnify`) | ecommerce | api_key | 7 (7/0) | — | — | yes |  | no |
| PayPal (`paypal`) | ecommerce | api_key | 6 (6/0) | — | — | yes |  | no |
| Printful (`printful`) | ecommerce | api_key, bearer_token | 3 (3/0) | — | — | yes |  | no |
| Printify (`printify`) | ecommerce | api_key, bearer_token | 3 (3/0) | — | — | yes |  | no |
| Razorpay (`razorpay`) | ecommerce | api_key | 6 (6/0) | new_transaction | — | yes |  | no |
| Shippo (`shippo`) | ecommerce | api_key, bearer_token | 3 (3/0) | — | — | yes |  | no |
| ShipStation (`shipstation`) | ecommerce | basic_auth | 3 (3/0) | — | — | yes |  | no |
| Shopify (`shopify`) | ecommerce | api_key | 7 (7/0) | new_order | order_created | yes |  | no |
| Square (`square`) | ecommerce | oauth2, api_key | 7 (7/0) | new_transaction | — | yes |  | no |
| Squarespace (`squarespace`) | ecommerce | api_key, bearer_token | 3 (3/0) | new_order | — | yes |  | no |
| Stripe Billing (`stripe_billing`) | ecommerce | bearer_token | 8 (8/0) | new_subscription | — | yes |  | no |
| Webflow (`webflow`) | ecommerce | bearer_token | 8 (8/0) | new_collection_item | — | yes |  | no |
| WooCommerce (`woocommerce`) | ecommerce | basic_auth | 6 (6/0) | new_order | — | yes |  | no |
| WooCommerce Extra (`woocommerce_extra`) | ecommerce | basic_auth | 3 (3/0) | — | — | NO |  | no |
| Facebook Lead Ads (`facebook_lead_ads`) | lead_generation | oauth2, bearer_token, api_key | 4 (4/0) | new_lead | — | yes |  | no |
| ActiveCampaign (`activecampaign`) | marketing | api_key | 5 (5/0) | new_contact | — | yes |  | no |
| Brevo (`brevo`) | marketing | api_key | 6 (6/0) | new_contact | — | yes |  | no |
| Constant Contact (`constant_contact`) | marketing | oauth2 | 6 (6/0) | — | — | yes |  | no |
| ConvertKit (`convertkit`) | marketing | api_key | 6 (6/0) | new_subscriber | — | yes |  | no |
| Customer.io (`customer_io`) | marketing | basic_auth | 7 (7/0) | new_event | — | yes |  | no |
| GetResponse (`getresponse`) | marketing | api_key | 8 (8/0) | new_subscriber | — | yes |  | no |
| Iterable (`iterable`) | marketing | api_key | 8 (8/0) | new_list | — | yes |  | no |
| Klaviyo (`klaviyo`) | marketing | api_key | 4 (4/0) | new_profile | — | yes |  | no |
| Mailchimp (`mailchimp`) | marketing | api_key | 4 (4/0) | new_subscriber | — | yes |  | no |
| Mailchimp Extra (`mailchimp_extra`) | marketing | api_key | 3 (3/0) | — | — | NO |  | no |
| MailerLite (`mailerlite`) | marketing | api_key | 6 (6/0) | new_subscriber | — | yes |  | no |
| Mailgun (`mailgun`) | marketing | api_key | 5 (5/0) | new_event | — | yes |  | no |
| Marketo (`marketo`) | marketing | api_key, bearer_token | 3 (3/0) | — | — | yes |  | no |
| Moosend (`moosend`) | marketing | api_key | 3 (3/0) | — | — | yes |  | no |
| Omnisend (`omnisend`) | marketing | api_key | 8 (8/0) | — | — | yes |  | no |
| Pardot (`pardot`) | marketing | api_key, bearer_token | 2 (2/0) | — | — | yes |  | no |
| Postmark (`postmark`) | marketing | api_key | 5 (5/0) | new_bounce | — | yes |  | no |
| SendGrid (`sendgrid`) | marketing | api_key | 2 (2/0) | — | — | yes |  | no |
| WordPress (`wordpress`) | marketing | basic_auth | 8 (8/0) | new_comment | — | yes |  | no |
| Attentive (`attentive`) | messaging | api_key, bearer_token | 3 (3/0) | new_subscriber | — | yes |  | no |
| Discord (`discord`) | messaging | api_key | 5 (5/0) | new_message | — | yes |  | no |
| Facebook Messenger (`facebook_messenger`) | messaging | oauth2, bearer_token, api_key | 4 (4/0) | new_message | — | yes |  | no |
| Mailchimp Transactional (Mandrill) (`mandrill`) | messaging | api_key | 3 (3/0) | — | — | yes |  | no |
| OneSignal (`onesignal`) | messaging | api_key | 6 (6/0) | — | — | yes |  | no |
| Podium (`podium`) | messaging | bearer_token | 10 (10/0) | new_message | — | yes |  | no |
| Reddit Extra (`reddit_extra`) | messaging | api_key, bearer_token | 3 (3/0) | — | — | NO |  | no |
| SendGrid Extra (`sendgrid_extra`) | messaging | api_key, bearer_token | 3 (3/0) | — | — | NO |  | no |
| Slack (`slack`) | messaging | oauth2 | 8 (7/1: send_message) | new_message | — | yes |  | no |
| Microsoft Teams (`teams`) | messaging | oauth2, bearer_token | 5 (5/0) | — | new_message | yes |  | no |
| Telegram Bot (`telegram`) | messaging | api_key | 6 (6/0) | new_message | — | yes |  | no |
| Twitch (`twitch`) | messaging | api_key, bearer_token | 3 (3/0) | — | — | yes |  | no |
| WhatsApp Business (`whatsapp`) | messaging | api_key | 5 (5/0) | — | — | yes |  | no |
| Aha! (`aha`) | productivity | bearer_token | 7 (7/0) | — | — | yes |  | no |
| Asana (`asana`) | productivity | api_key | 4 (4/0) | new_task | — | yes |  | no |
| BambooHR (`bamboohr`) | productivity | api_key | 6 (6/0) | new_employee | — | yes |  | no |
| Basecamp (`basecamp`) | productivity | oauth2 | 6 (6/0) | new_todo | — | yes |  | no |
| Calendly Extra (`calendly_extra`) | productivity | api_key, bearer_token | 3 (3/0) | — | — | NO |  | no |
| ClickUp (`clickup`) | productivity | api_key | 4 (4/0) | new_task | — | yes |  | no |
| ClickUp Extra (`clickup_extra`) | productivity | api_key | 3 (3/0) | — | — | NO |  | no |
| Coda (`coda`) | productivity | bearer_token | 7 (7/0) | new_row | — | yes |  | no |
| Connecteam (`connecteam`) | productivity | api_key, bearer_token | 3 (3/0) | — | — | yes |  | no |
| Deel (`deel`) | productivity | bearer_token | 7 (7/0) | — | — | yes |  | no |
| Deputy (`deputy`) | productivity | api_key, bearer_token | 3 (3/0) | — | — | yes |  | no |
| DocuSign (`docusign`) | productivity | bearer_token | 6 (6/0) | new_envelope | — | yes |  | no |
| Figma (`figma`) | productivity | api_key, bearer_token | 3 (3/0) | — | — | yes |  | no |
| Google Docs (`google_docs`) | productivity | api_key, bearer_token | 2 (2/0) | — | — | yes |  | no |
| Google Slides (`google_slides`) | productivity | api_key, bearer_token | 2 (2/0) | — | — | yes |  | no |
| GoToWebinar (`gotowebinar`) | productivity | bearer_token | 6 (6/0) | — | — | yes |  | no |
| Greenhouse (`greenhouse`) | productivity | api_key | 6 (6/0) | new_candidate | — | yes |  | no |
| Gusto (`gusto`) | productivity | oauth2 | 7 (7/0) | — | — | yes |  | no |
| Harvest (`harvest`) | productivity | api_key, bearer_token | 3 (3/0) | — | — | yes |  | no |
| Bob (HiBob) (`hibob`) | productivity | api_key, bearer_token | 3 (3/0) | — | — | yes |  | no |
| Homebase (`homebase`) | productivity | api_key, bearer_token | 3 (3/0) | — | — | yes |  | no |
| Lever (`lever`) | productivity | oauth2 | 6 (6/0) | new_candidate | — | yes |  | no |
| Linear Projects (`linear_projects`) | productivity | api_key | 6 (6/0) | new_task | — | yes |  | no |
| Miro (`miro`) | productivity | bearer_token | 7 (7/0) | new_page | — | yes |  | no |
| Monday.com (`monday`) | productivity | oauth2, api_key | 8 (8/0) | new_item | — | yes |  | no |
| Monday.com Extra (`monday_extra`) | productivity | api_key | 2 (2/0) | — | — | NO |  | no |
| Monday.com Updates (`monday_updates`) | productivity | api_key | 4 (4/0) | new_update | — | yes |  | no |
| Notion Databases (`notion_databases`) | productivity | bearer_token, api_key | 6 (6/0) | new_page | — | yes |  | no |
| PandaDoc (`pandadoc`) | productivity | api_key | 7 (7/0) | — | — | yes |  | no |
| Personio (`personio`) | productivity | api_key | 6 (6/0) | — | — | yes |  | no |
| Pocket (`pocket`) | productivity | api_key, bearer_token | 2 (2/0) | — | — | NO |  | no |
| Rippling (`rippling`) | productivity | api_key, bearer_token | 3 (3/0) | — | — | yes |  | no |
| Smartsheet (`smartsheet`) | productivity | bearer_token | 6 (6/0) | new_row | — | yes |  | no |
| Smartsheet Extra (`smartsheet_extra`) | productivity | api_key, bearer_token | 3 (3/0) | — | — | NO |  | no |
| Todoist Extra (`todoist_extra`) | productivity | api_key, bearer_token | 3 (3/0) | — | — | NO |  | no |
| Trello (`trello`) | productivity | api_key | 4 (4/0) | new_card | — | yes |  | no |
| When I Work (`when_i_work`) | productivity | api_key, bearer_token | 3 (3/0) | — | — | yes |  | no |
| Workable (`workable`) | productivity | bearer_token | 5 (5/0) | — | — | yes |  | no |
| Workday (`workday`) | productivity | api_key, bearer_token | 2 (2/0) | — | — | NO |  | no |
| Bluesky (`bluesky`) | social | api_key, bearer_token | 4 (4/0) | new_mention | — | yes |  | no |
| Facebook Pages (`facebook_pages`) | social | oauth2, bearer_token, api_key | 27 (27/0) | new_item | — | yes |  | no |
| Instagram (`instagram`) | social | oauth2, bearer_token, api_key | 25 (25/0) | new_comment | — | yes |  | no |
| LinkedIn (`linkedin`) | social | bearer_token | 3 (3/0) | — | — | yes |  | no |
| Mastodon (`mastodon`) | social | bearer_token | 4 (4/0) | new_mention | — | yes |  | no |
| Pinterest (`pinterest`) | social | api_key, bearer_token | 3 (3/0) | — | — | yes |  | no |
| Reddit (`reddit`) | social | basic_auth | 3 (3/0) | — | — | yes |  | no |
| Threads (`threads`) | social | api_key, bearer_token | 3 (3/0) | — | — | yes |  | no |
| TikTok (`tiktok`) | social | bearer_token | 5 (5/0) | — | — | yes |  | no |
| X (Twitter) (`x`) | social | bearer_token | 5 (5/0) | new_mention | — | yes |  | no |
| YouTube (`youtube`) | social | bearer_token | 4 (4/0) | — | — | yes |  | no |
| Box (`box`) | storage | oauth2 | 6 (6/0) | new_file | — | yes |  | no |
| Box Extra (`box_extra`) | storage | api_key, bearer_token | 3 (3/0) | — | — | NO |  | no |
| Cloudinary (`cloudinary`) | storage | basic_auth | 5 (5/0) | — | — | yes |  | no |
| Dropbox (`dropbox`) | storage | oauth2 | 4 (4/0) | new_or_updated_file | — | yes |  | no |
| Google Drive (`google_drive`) | storage | oauth2 | 5 (5/0) | new_file | — | yes |  | no |
| OneDrive (`onedrive`) | storage | api_key, bearer_token | 3 (3/0) | — | — | yes |  | no |
| AWS S3 (`s3`) | storage | api_key | 4 (4/0) | — | — | yes |  | no |
| Unsplash (`unsplash`) | storage | api_key, bearer_token | 3 (3/0) | — | — | yes |  | no |
| Vimeo (`vimeo`) | storage | api_key, bearer_token | 3 (3/0) | — | — | yes |  | no |
| Calendly (`calendly`) | utility | api_key | 6 (6/0) | new_invitee | invitee_created | yes |  | no |
| Eventbrite (`eventbrite`) | utility | api_key | 5 (5/0) | new_attendee | order_placed | yes |  | no |
| Flutterwave (`flutterwave`) | utility | api_key | 6 (6/0) | new_transaction | charge_completed | yes |  | no |
| Google Forms (`google_forms`) | utility | oauth2 | 3 (3/0) | new_response | form_submitted | yes |  | no |
| HTTP Poller (`http_poller`) | utility | none | 1 (1/0) | — | — | NO |  | no |
| HTTP Request (`http_request`) | utility | bearer_token, api_key, basic_auth | 1 (0/1: request) | — | webhook | NO |  | no |
| IFTTT (`ifttt`) | utility | api_key, bearer_token | 1 (1/0) | — | — | NO |  | no |
| Luma (`luma`) | utility | api_key | 4 (4/0) | — | — | yes |  | no |
| M-Pesa (`mpesa`) | utility | api_key, basic_auth | 4 (4/0) | — | stk_callback | yes |  | no |
| Notion (`notion`) | utility | oauth2, bearer_token, api_key | 4 (4/0) | new_page | page_updated | yes |  | no |
| Paystack (`paystack`) | utility | api_key | 6 (6/0) | new_transaction | charge_success | yes |  | no |
| RSS Feed (`rss`) | utility | bearer_token | 0 (0/0) | — | — | NO |  | no |
| Stripe (`stripe`) | utility | api_key | 4 (4/0) | new_transaction | payment_succeeded | yes |  | no |
| Todoist (`todoist`) | utility | api_key | 5 (5/0) | new_task | — | yes |  | no |
| Typeform (`typeform`) | utility | api_key | 4 (4/0) | new_response | form_submitted | yes |  | no |
| Webhook Sender (`webhook_sender`) | utility | none | 1 (1/0) | — | — | NO |  | no |
| Wufoo (`wufoo`) | utility | api_key | 3 (3/0) | new_response | — | yes |  | no |
