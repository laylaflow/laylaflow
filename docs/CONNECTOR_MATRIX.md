# Connector capability matrix

Generated from the production modules by `scripts/generate-connector-matrix.ts` — never edit by hand.
The conformance harness (`src/__tests__/215-connector-conformance.test.ts`) fails CI when this file
no longer matches the code, so the matrix cannot rot.

Integrations: **213** · Operations: **998** · Polling-trigger integrations: **73**

Legend: **ops** = catalog operations (runtime = executed by the connector registry, inline = adapter in `integration-manager.ts` or engine-native); **polling** = canonical event-trigger event; **webhook** = additional webhook-delivered triggers; **probe** = credential test-connection probe.

| Integration | Category | Auth | Ops (rt/inline) | Polling trigger | Webhook triggers | Probe | Premium |
|---|---|---|---|---|---|---|---|
| Avalara (`avalara`) | accounting | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| Brex (`brex`) | accounting | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| Chargebee (`chargebee`) | accounting | basic_auth | 4 (4/0) | — | — | yes |  |
| Chargify (`chargify`) | accounting | api_key | 3 (3/0) | — | — | yes |  |
| Plaid (`plaid`) | accounting | api_key | 8 (8/0) | new_transaction | — | yes |  |
| QuickBooks (`quickbooks`) | accounting | oauth2 | 6 (6/0) | — | — | yes |  |
| QuickBooks Extra (`quickbooks_extra`) | accounting | api_key, bearer_token | 3 (3/0) | — | — | NO |  |
| Ramp (`ramp`) | accounting | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| Recurly (`recurly`) | accounting | api_key | 4 (4/0) | — | — | yes |  |
| Splitwise (`splitwise`) | accounting | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| TaxJar (`taxjar`) | accounting | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| Wise (`wise`) | accounting | api_key | 7 (7/0) | new_transfer | — | yes |  |
| Xero (`xero`) | accounting | oauth2 | 6 (6/0) | — | — | yes |  |
| Zoho Books (`zoho_books`) | accounting | bearer_token | 4 (4/0) | — | — | yes |  |
| Anthropic Claude (`anthropic`) | ai | api_key | 1 (0/1: message) | — | — | NO |  |
| OpenAI (`openai`) | ai | api_key | 4 (3/1: chat_completion) | — | — | yes |  |
| OpenRouter (your own key) (`openrouter`) | ai | api_key | 0 (0/0) | — | — | NO |  |
| Amplitude (`amplitude`) | analytics | basic_auth | 5 (5/0) | new_event | — | yes |  |
| Amplitude Extra (`amplitude_extra`) | analytics | api_key | 2 (2/0) | — | — | NO |  |
| Datadog (`datadog`) | analytics | api_key | 3 (3/0) | — | — | yes |  |
| Google Analytics 4 (`google_analytics_4`) | analytics | bearer_token | 5 (5/0) | new_report_row | — | yes |  |
| Mixpanel (`mixpanel`) | analytics | basic_auth | 6 (6/0) | new_event | — | yes |  |
| Mixpanel Extra (`mixpanel_extra`) | analytics | api_key | 2 (2/0) | — | — | NO |  |
| New Relic (`new_relic`) | analytics | api_key | 3 (3/0) | — | — | yes |  |
| PostHog (`posthog`) | analytics | api_key | 10 (10/0) | new_event | — | yes |  |
| Segment (`segment`) | analytics | bearer_token | 5 (5/0) | new_destination | — | yes |  |
| Aircall (`aircall`) | communication | basic_auth | 8 (8/0) | new_call | — | yes |  |
| Crisp (`crisp`) | communication | api_key, bearer_token | 3 (3/0) | — | — | NO |  |
| Crisp Extra (`crisp_extra`) | communication | api_key, bearer_token | 2 (2/0) | — | — | NO |  |
| Freshdesk (`freshdesk`) | communication | api_key | 2 (2/0) | — | — | yes |  |
| Freshdesk Extra (`freshdesk_extra`) | communication | api_key | 3 (3/0) | — | — | NO |  |
| Freshdesk Tickets (`freshdesk_tickets`) | communication | api_key | 7 (7/0) | new_event | — | yes |  |
| Front (`front`) | communication | api_key, bearer_token | 8 (8/0) | new_conversation | — | yes |  |
| Gmail (`gmail`) | communication | oauth2 | 7 (7/0) | new_email | — | yes |  |
| Google Calendar (`google_calendar`) | communication | oauth2 | 6 (6/0) | new_event | — | yes |  |
| Google Meet (`google_meet`) | communication | api_key, bearer_token | 2 (2/0) | — | — | yes |  |
| Help Scout (`helpscout`) | communication | basic_auth | 2 (2/0) | — | — | yes |  |
| Microsoft Outlook (`outlook`) | communication | oauth2 | 5 (5/0) | — | — | yes |  |
| RingCentral (`ringcentral`) | communication | bearer_token | 6 (6/0) | new_call | — | yes |  |
| Twilio (`twilio`) | communication | api_key, basic_auth | 4 (4/0) | — | incoming_sms | yes |  |
| Twilio Extra (`twilio_extra`) | communication | api_key | 3 (3/0) | — | — | NO |  |
| Twilio Voice (`twilio_voice`) | communication | basic_auth | 6 (6/0) | — | — | yes |  |
| Zendesk (`zendesk`) | communication | basic_auth, api_key | 6 (6/0) | new_ticket | — | yes |  |
| Zoom (`zoom`) | communication | oauth2 | 5 (5/0) | — | — | yes |  |
| Capsule CRM (`capsule_crm`) | crm | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| Close CRM (`close_crm`) | crm | api_key | 8 (8/0) | new_lead | — | yes |  |
| Close CRM Extra (`close_crm_extra`) | crm | api_key | 3 (3/0) | — | — | NO |  |
| Copper CRM (`copper_crm`) | crm | basic_auth | 8 (8/0) | — | — | yes |  |
| GoHighLevel (`gohighlevel`) | crm | api_key, bearer_token | 4 (4/0) | — | — | yes |  |
| HubSpot (`hubspot`) | crm | api_key, oauth2 | 4 (4/0) | — | deal_stage_changed | yes | yes |
| HubSpot Deals (`hubspot_deals`) | crm | bearer_token | 7 (7/0) | new_deal | — | yes |  |
| Insightly (`insightly`) | crm | api_key | 3 (3/0) | — | — | yes |  |
| Intercom (`intercom`) | crm | oauth2, api_key | 6 (6/0) | new_conversation | — | yes |  |
| Keap (`keap`) | crm | api_key, bearer_token | 4 (4/0) | — | — | yes |  |
| Odoo (`odoo`) | crm | basic_auth | 4 (4/0) | — | — | yes |  |
| Ontraport (`ontraport`) | crm | api_key | 3 (3/0) | — | — | yes |  |
| Outreach (`outreach`) | crm | bearer_token | 8 (8/0) | new_prospect | — | yes |  |
| Pipedrive (`pipedrive`) | crm | api_key | 7 (7/0) | new_deal | — | yes |  |
| Pipedrive Extra (`pipedrive_extra`) | crm | api_key | 4 (4/0) | — | — | NO |  |
| Salesforce (`salesforce`) | crm | oauth2 | 4 (4/0) | — | record_created | yes | yes |
| Zoho CRM (`zoho_crm`) | crm | oauth2 | 6 (6/0) | — | — | yes |  |
| Airtable (`airtable`) | database | api_key | 4 (4/0) | — | record_created | yes |  |
| Baserow (`baserow`) | database | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| Google Sheets (`google_sheets`) | database | oauth2 | 4 (4/0) | new_row | row_updated | yes |  |
| MySQL (`mysql`) | database | api_key | 3 (3/0) | — | — | yes |  |
| NocoDB (`nocodb`) | database | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| Postgres (`postgres`) | database | api_key | 3 (3/0) | — | — | yes |  |
| Redis (`redis`) | database | api_key | 4 (4/0) | — | — | yes |  |
| Supabase (`supabase`) | database | api_key | 6 (6/0) | new_row | — | yes |  |
| Supabase Extra (`supabase_extra`) | database | api_key | 2 (2/0) | — | — | NO |  |
| Generic API Proxy (`api_proxy`) | developer | api_key, bearer_token | 2 (2/0) | — | — | NO |  |
| Bitbucket (`bitbucket`) | developer | api_key, bearer_token | 4 (4/0) | — | — | yes |  |
| CircleCI (`circle_ci`) | developer | api_key | 3 (3/0) | — | — | yes |  |
| Cloudflare (`cloudflare`) | developer | api_key | 6 (6/0) | — | — | yes |  |
| Docker Hub (`docker_hub`) | developer | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| GitHub (`github`) | developer | bearer_token | 6 (6/0) | new_issue | push, pull_request | yes |  |
| GitLab (`gitlab`) | developer | bearer_token | 8 (8/0) | new_merge_request | — | yes |  |
| Jenkins (`jenkins`) | developer | basic_auth | 3 (3/0) | — | — | yes |  |
| Jira (`jira`) | developer | basic_auth | 5 (5/0) | new_issue | — | yes |  |
| Linear (`linear`) | developer | api_key | 5 (5/0) | new_issue | — | yes |  |
| PagerDuty (`pagerduty`) | developer | api_key | 4 (4/0) | — | — | yes |  |
| Sentry (`sentry`) | developer | api_key | 6 (6/0) | new_unresolved_issue | — | yes |  |
| Sentry Extra (`sentry_extra`) | developer | api_key, bearer_token | 3 (3/0) | — | — | NO |  |
| Split (`split`) | developer | api_key | 7 (7/0) | new_event | — | yes |  |
| Statuspage (`statuspage`) | developer | api_key | 4 (4/0) | — | — | yes |  |
| Vercel (`vercel`) | developer | bearer_token | 8 (8/0) | new_deployment | — | yes |  |
| Vercel Extra (`vercel_extra`) | developer | api_key, bearer_token | 3 (3/0) | — | — | NO |  |
| BigCommerce (`bigcommerce`) | ecommerce | bearer_token | 6 (6/0) | new_order | — | yes |  |
| Etsy (`etsy`) | ecommerce | api_key | 3 (3/0) | — | — | yes |  |
| Magento (`magento`) | ecommerce | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| Monnify (`monnify`) | ecommerce | api_key | 7 (7/0) | — | — | yes |  |
| PayPal (`paypal`) | ecommerce | api_key | 6 (6/0) | — | — | yes |  |
| Printful (`printful`) | ecommerce | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| Printify (`printify`) | ecommerce | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| Razorpay (`razorpay`) | ecommerce | api_key | 6 (6/0) | — | — | yes |  |
| Shippo (`shippo`) | ecommerce | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| ShipStation (`shipstation`) | ecommerce | basic_auth | 3 (3/0) | — | — | yes |  |
| Shopify (`shopify`) | ecommerce | api_key | 7 (7/0) | — | order_created | yes |  |
| Square (`square`) | ecommerce | oauth2, api_key | 7 (7/0) | — | — | yes |  |
| Squarespace (`squarespace`) | ecommerce | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| Stripe Billing (`stripe_billing`) | ecommerce | bearer_token | 8 (8/0) | new_subscription | — | yes |  |
| Webflow (`webflow`) | ecommerce | bearer_token | 8 (8/0) | new_collection_item | — | yes |  |
| WooCommerce (`woocommerce`) | ecommerce | basic_auth | 6 (6/0) | new_order | — | yes |  |
| WooCommerce Extra (`woocommerce_extra`) | ecommerce | basic_auth | 3 (3/0) | — | — | NO |  |
| Facebook Lead Ads (`facebook_lead_ads`) | lead_generation | oauth2, bearer_token, api_key | 4 (4/0) | new_lead | — | yes |  |
| ActiveCampaign (`activecampaign`) | marketing | api_key | 5 (5/0) | — | — | yes |  |
| Brevo (`brevo`) | marketing | api_key | 6 (6/0) | — | — | yes |  |
| Constant Contact (`constant_contact`) | marketing | oauth2 | 6 (6/0) | — | — | yes |  |
| ConvertKit (`convertkit`) | marketing | api_key | 6 (6/0) | new_subscriber | — | yes |  |
| Customer.io (`customer_io`) | marketing | basic_auth | 7 (7/0) | new_event | — | yes |  |
| GetResponse (`getresponse`) | marketing | api_key | 8 (8/0) | new_subscriber | — | yes |  |
| Iterable (`iterable`) | marketing | api_key | 8 (8/0) | new_list | — | yes |  |
| Klaviyo (`klaviyo`) | marketing | api_key | 4 (4/0) | new_profile | — | yes |  |
| Mailchimp (`mailchimp`) | marketing | api_key | 4 (4/0) | new_subscriber | — | yes |  |
| Mailchimp Extra (`mailchimp_extra`) | marketing | api_key | 3 (3/0) | — | — | NO |  |
| MailerLite (`mailerlite`) | marketing | api_key | 6 (6/0) | new_subscriber | — | yes |  |
| Mailgun (`mailgun`) | marketing | api_key | 5 (5/0) | new_event | — | yes |  |
| Marketo (`marketo`) | marketing | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| Moosend (`moosend`) | marketing | api_key | 3 (3/0) | — | — | yes |  |
| Omnisend (`omnisend`) | marketing | api_key | 8 (8/0) | — | — | yes |  |
| Pardot (`pardot`) | marketing | api_key, bearer_token | 2 (2/0) | — | — | yes |  |
| Postmark (`postmark`) | marketing | api_key | 5 (5/0) | new_bounce | — | yes |  |
| SendGrid (`sendgrid`) | marketing | api_key | 2 (2/0) | — | — | yes |  |
| WordPress (`wordpress`) | marketing | basic_auth | 8 (8/0) | new_comment | — | yes |  |
| Attentive (`attentive`) | messaging | api_key, bearer_token | 3 (3/0) | new_subscriber | — | yes |  |
| Discord (`discord`) | messaging | api_key | 5 (5/0) | new_message | — | yes |  |
| Facebook Messenger (`facebook_messenger`) | messaging | oauth2, bearer_token, api_key | 4 (4/0) | new_message | — | yes |  |
| Mailchimp Transactional (Mandrill) (`mandrill`) | messaging | api_key | 3 (3/0) | — | — | yes |  |
| OneSignal (`onesignal`) | messaging | api_key | 6 (6/0) | — | — | yes |  |
| Podium (`podium`) | messaging | bearer_token | 10 (10/0) | new_message | — | yes |  |
| Reddit Extra (`reddit_extra`) | messaging | api_key, bearer_token | 3 (3/0) | — | — | NO |  |
| SendGrid Extra (`sendgrid_extra`) | messaging | api_key, bearer_token | 3 (3/0) | — | — | NO |  |
| Slack (`slack`) | messaging | oauth2 | 8 (7/1: send_message) | new_message | — | yes |  |
| Microsoft Teams (`teams`) | messaging | oauth2, bearer_token | 5 (5/0) | — | new_message | yes |  |
| Telegram Bot (`telegram`) | messaging | api_key | 6 (6/0) | new_message | — | yes |  |
| Twitch (`twitch`) | messaging | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| WhatsApp Business (`whatsapp`) | messaging | api_key | 5 (5/0) | — | — | yes |  |
| Aha! (`aha`) | productivity | bearer_token | 7 (7/0) | — | — | yes |  |
| Asana (`asana`) | productivity | api_key | 4 (4/0) | new_task | — | yes |  |
| BambooHR (`bamboohr`) | productivity | api_key | 6 (6/0) | new_employee | — | yes |  |
| Basecamp (`basecamp`) | productivity | oauth2 | 6 (6/0) | new_todo | — | yes |  |
| Calendly Extra (`calendly_extra`) | productivity | api_key, bearer_token | 3 (3/0) | — | — | NO |  |
| ClickUp (`clickup`) | productivity | api_key | 4 (4/0) | new_task | — | yes |  |
| ClickUp Extra (`clickup_extra`) | productivity | api_key | 3 (3/0) | — | — | NO |  |
| Coda (`coda`) | productivity | bearer_token | 7 (7/0) | new_row | — | yes |  |
| Connecteam (`connecteam`) | productivity | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| Deel (`deel`) | productivity | bearer_token | 7 (7/0) | — | — | yes |  |
| Deputy (`deputy`) | productivity | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| DocuSign (`docusign`) | productivity | bearer_token | 6 (6/0) | new_envelope | — | yes |  |
| Figma (`figma`) | productivity | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| Google Docs (`google_docs`) | productivity | api_key, bearer_token | 2 (2/0) | — | — | yes |  |
| Google Slides (`google_slides`) | productivity | api_key, bearer_token | 2 (2/0) | — | — | yes |  |
| GoToWebinar (`gotowebinar`) | productivity | bearer_token | 6 (6/0) | — | — | yes |  |
| Greenhouse (`greenhouse`) | productivity | api_key | 6 (6/0) | new_candidate | — | yes |  |
| Gusto (`gusto`) | productivity | oauth2 | 7 (7/0) | — | — | yes |  |
| Harvest (`harvest`) | productivity | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| Bob (HiBob) (`hibob`) | productivity | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| Homebase (`homebase`) | productivity | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| Lever (`lever`) | productivity | oauth2 | 6 (6/0) | new_candidate | — | yes |  |
| Linear Projects (`linear_projects`) | productivity | api_key | 6 (6/0) | new_task | — | yes |  |
| Miro (`miro`) | productivity | bearer_token | 7 (7/0) | new_page | — | yes |  |
| Monday.com (`monday`) | productivity | oauth2, api_key | 8 (8/0) | new_item | — | yes |  |
| Monday.com Extra (`monday_extra`) | productivity | api_key | 2 (2/0) | — | — | NO |  |
| Monday.com Updates (`monday_updates`) | productivity | api_key | 4 (4/0) | new_update | — | yes |  |
| Notion Databases (`notion_databases`) | productivity | bearer_token, api_key | 6 (6/0) | new_page | — | yes |  |
| PandaDoc (`pandadoc`) | productivity | api_key | 7 (7/0) | — | — | yes |  |
| Personio (`personio`) | productivity | api_key | 6 (6/0) | — | — | yes |  |
| Pocket (`pocket`) | productivity | api_key, bearer_token | 2 (2/0) | — | — | NO |  |
| Rippling (`rippling`) | productivity | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| Smartsheet (`smartsheet`) | productivity | bearer_token | 6 (6/0) | new_row | — | yes |  |
| Smartsheet Extra (`smartsheet_extra`) | productivity | api_key, bearer_token | 3 (3/0) | — | — | NO |  |
| Todoist Extra (`todoist_extra`) | productivity | api_key, bearer_token | 3 (3/0) | — | — | NO |  |
| Trello (`trello`) | productivity | api_key | 4 (4/0) | new_card | — | yes |  |
| When I Work (`when_i_work`) | productivity | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| Workable (`workable`) | productivity | bearer_token | 5 (5/0) | — | — | yes |  |
| Workday (`workday`) | productivity | api_key, bearer_token | 2 (2/0) | — | — | NO |  |
| Bluesky (`bluesky`) | social | api_key, bearer_token | 4 (4/0) | new_mention | — | yes |  |
| Facebook Pages (`facebook_pages`) | social | oauth2, bearer_token, api_key | 27 (27/0) | new_item | — | yes |  |
| Instagram (`instagram`) | social | oauth2, bearer_token, api_key | 25 (25/0) | new_comment | — | yes |  |
| LinkedIn (`linkedin`) | social | bearer_token | 3 (3/0) | — | — | yes |  |
| Mastodon (`mastodon`) | social | bearer_token | 4 (4/0) | new_mention | — | yes |  |
| Pinterest (`pinterest`) | social | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| Reddit (`reddit`) | social | basic_auth | 3 (3/0) | — | — | yes |  |
| Threads (`threads`) | social | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| TikTok (`tiktok`) | social | bearer_token | 5 (5/0) | — | — | yes |  |
| X (Twitter) (`x`) | social | bearer_token | 5 (5/0) | new_mention | — | yes |  |
| YouTube (`youtube`) | social | bearer_token | 4 (4/0) | — | — | yes |  |
| Box (`box`) | storage | oauth2 | 6 (6/0) | new_file | — | yes |  |
| Box Extra (`box_extra`) | storage | api_key, bearer_token | 3 (3/0) | — | — | NO |  |
| Cloudinary (`cloudinary`) | storage | basic_auth | 5 (5/0) | — | — | yes |  |
| Dropbox (`dropbox`) | storage | oauth2 | 4 (4/0) | — | — | yes |  |
| Google Drive (`google_drive`) | storage | oauth2 | 5 (5/0) | — | — | yes |  |
| OneDrive (`onedrive`) | storage | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| AWS S3 (`s3`) | storage | api_key | 4 (4/0) | — | — | yes |  |
| Unsplash (`unsplash`) | storage | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| Vimeo (`vimeo`) | storage | api_key, bearer_token | 3 (3/0) | — | — | yes |  |
| Calendly (`calendly`) | utility | api_key | 6 (6/0) | new_invitee | invitee_created | yes |  |
| Eventbrite (`eventbrite`) | utility | api_key | 5 (5/0) | — | order_placed | yes |  |
| Flutterwave (`flutterwave`) | utility | api_key | 6 (6/0) | — | charge_completed | yes |  |
| Google Forms (`google_forms`) | utility | oauth2 | 3 (3/0) | — | form_submitted | yes |  |
| HTTP Poller (`http_poller`) | utility | none | 1 (1/0) | — | — | NO |  |
| HTTP Request (`http_request`) | utility | bearer_token, api_key, basic_auth | 1 (0/1: request) | — | webhook | NO |  |
| IFTTT (`ifttt`) | utility | api_key, bearer_token | 1 (1/0) | — | — | NO |  |
| Luma (`luma`) | utility | api_key | 4 (4/0) | — | — | yes |  |
| M-Pesa (`mpesa`) | utility | api_key, basic_auth | 4 (4/0) | — | stk_callback | yes |  |
| Notion (`notion`) | utility | oauth2, bearer_token, api_key | 4 (4/0) | new_page | page_updated | yes |  |
| Paystack (`paystack`) | utility | api_key | 6 (6/0) | — | charge_success | yes |  |
| RSS Feed (`rss`) | utility | bearer_token | 0 (0/0) | — | — | NO |  |
| Stripe (`stripe`) | utility | api_key | 4 (4/0) | — | payment_succeeded | yes |  |
| Todoist (`todoist`) | utility | api_key | 5 (5/0) | new_task | — | yes |  |
| Typeform (`typeform`) | utility | api_key | 4 (4/0) | — | form_submitted | yes |  |
| Webhook Sender (`webhook_sender`) | utility | none | 1 (1/0) | — | — | NO |  |
| Wufoo (`wufoo`) | utility | api_key | 3 (3/0) | — | — | yes |  |
