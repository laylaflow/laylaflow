/** The terms, privacy notice and cookie notice, in plain language. They describe what the product does today. */
import { SITE } from '@/lib/site-config'

export interface LegalSection { heading: string; paragraphs: string[] }
export interface LegalDoc { slug: 'terms' | 'privacy' | 'cookies'; title: string; summary: string; sections: LegalSection[] }

/** A sentence naming the support address, or nothing until one is configured. */
const writeTo = (lead: string) => (SITE.contactEmail ? ` ${lead} ${SITE.contactEmail}.` : '')

const who = `${SITE.company} ("we", "us") runs ${SITE.name}.`

export const LEGAL_DOCS: Record<LegalDoc['slug'], LegalDoc> = {
  terms: {
    slug: 'terms',
    title: 'Terms of Service',
    summary: `The rules for using ${SITE.name}.`,
    sections: [
      { heading: 'Who we are and what this covers', paragraphs: [`${who} These terms apply when you create an account or use the service. If you use ${SITE.name} for an organisation, you confirm you may accept these terms for it.`] },
      { heading: 'Your account', paragraphs: ['Give accurate details and keep your password safe. You are responsible for what happens under your account, including what workflows you set to run. Tell us at once if you think someone else has access.'] },
      { heading: 'What you may and may not do', paragraphs: ['Use the service lawfully. Do not use it to send spam, to attack or probe other systems, to break the terms of the services you connect (such as Slack, Google or GitHub), to store or process data you have no right to, or to disrupt the service for others.', 'We may limit or suspend an account that does this, and we will say why where we can.'] },
      { heading: 'Your content and your connections', paragraphs: ['You own your workflows, data and documents. You give us permission to store and process them only to run the service for you. When you connect an account, you authorise workflows you build to act in that account, and you are responsible for those actions.', 'Connection credentials are stored encrypted.'] },
      { heading: 'AI features', paragraphs: ['Some steps use AI models. AI output can be wrong or incomplete. Check it before you rely on it, and use an approval step for anything that matters, such as messages to customers or changes to records. Content you send to an AI step is sent to the model provider you choose for that step.'] },
      { heading: 'Plans, payment and cancelling', paragraphs: ['There is a free plan and paid plans, with the limits shown on the pricing page. Paid plans are billed through our payment partners and renew each billing period until you cancel. If a payment fails, we may move the organisation back to the free plan, and anything beyond the free limits may stop running.', 'You can cancel at any time from the billing page. Access to the paid plan continues until the end of the period you have paid for, and then the organisation moves to the free plan. If you think you were charged in error, tell us and we will look into it.'] },
      { heading: 'Availability', paragraphs: ['We work to keep the service running but we do not promise it will be uninterrupted or error free. Workflows can fail because of problems in the services they connect to, so build in checks for anything critical.'] },
      { heading: 'Ending your use', paragraphs: ['You can stop using the service at any time. We may end or suspend access for serious or repeated breaches of these terms. After an account is closed we delete its data on the schedule in our privacy notice.'] },
      { heading: 'Liability', paragraphs: ['The service is provided as it is. To the extent the law allows, we are not responsible for indirect or consequential loss, lost profit, lost data, or loss that comes from workflows you build, from AI output, or from the services you connect. Our total responsibility for any claim about the service is limited to the amount you paid us for it in the three months before the claim arose, or zero if you use the free plan. Nothing in these terms limits responsibility that the law does not allow to be limited.'] },
      { heading: 'Law and disputes', paragraphs: ['These terms are governed by the laws of the Federal Republic of Nigeria. We will first try to settle any dispute by talking to you in good faith. If that fails, the courts of Lagos State have jurisdiction.', 'If the law of the country where you live gives you rights that cannot be waived by contract, those rights still apply.'] },
      { heading: 'Changes and contact', paragraphs: [`We may update these terms. If a change matters, we will tell you before it applies.${writeTo('Questions:')}`] },
    ],
  },
  privacy: {
    slug: 'privacy',
    title: 'Privacy Notice',
    summary: 'What we collect, why, who helps us handle it and what you can ask us to do.',
    sections: [
      { heading: 'Who is responsible', paragraphs: [`${who} ${writeTo('Contact for privacy questions and requests:')}`] },
      { heading: 'What we collect', paragraphs: ['Account details: your email address, name and password (stored as a secure hash by our sign-in provider).', 'What you build and run: workflows, forms, documents you add to a knowledge base, run inputs and outputs, and the logs of those runs.', 'Connections: credentials you save to connect other services. These are stored encrypted.', 'Billing: your plan, payment status and payment references. Card details are handled by the payment providers, not stored by us.', 'Technical data: IP address and similar details used for security, rate limiting and fixing faults.'] },
      { heading: 'Why we use it', paragraphs: ['To run the service you asked for, keep it secure, bill for paid plans, answer support requests and meet legal duties. We do not sell your data and we do not use your workflow data to train AI models.'] },
      { heading: 'Who helps us handle it', paragraphs: ['We use service providers to run the product: a database and sign-in provider (Supabase), payment providers (Paystack, Flutterwave and, in Kenya, M-Pesa) and hosting. When you use an AI step, the content of that step is sent to the AI provider you select (for example OpenAI, Anthropic or Google). When a workflow uses a service you connected, data goes to that service because you asked it to.', 'Our database and sign-in provider, Supabase, hosts our data in Ireland. Our application servers run on Railway in the United States. Payment references are handled by Paystack, Flutterwave and M-Pesa. Email digests, when you switch them on, are sent through Resend. Because these providers are outside your country, your data is processed abroad, under each provider\'s own data protection terms.'] },
      { heading: 'How long we keep it', paragraphs: ['Run records are deleted automatically after a retention period, 90 days by default. Account data is kept while your account is open. Payment and billing records are kept for as long as accounting and tax law require. Copies of data held in backups are used only to restore the service, are not edited, and are removed when the backup itself is deleted.'] },
      { heading: 'Your choices and rights', paragraphs: [`You can ask to see, correct, export or delete your personal data, and to object to certain uses. You can download a copy of your data and delete your account yourself in Settings, under Profile. Deleting removes your sign-in account and personal data straight away. For anything else,${SITE.contactEmail ? ` write to ${SITE.contactEmail}` : ' contact us'}. You may also complain to your data protection authority.`] },
      { heading: 'Security', paragraphs: ['Credentials are encrypted at rest, access is controlled by account and organisation, and sign-in sessions use protected cookies, and you can turn on two-factor sign-in with an authenticator app. No system is perfectly secure, so use strong, unique passwords.'] },
      { heading: 'Changes', paragraphs: ['If this notice changes in a way that matters, we will tell you before it applies.'] },
    ],
  },
  cookies: {
    slug: 'cookies',
    title: 'Cookie Notice',
    summary: 'The small pieces of data the site stores in your browser.',
    sections: [
      { heading: 'What we use', paragraphs: ['A sign-in cookie (fp_refresh_token). It keeps you signed in. It is protected so scripts on the page cannot read it, and it is needed for the service to work.', 'Local browser storage for things like whether you have seen the product tour. It stays on your device.'] },
      { heading: 'What we do not use', paragraphs: ['At the time of writing we do not use advertising cookies or third-party analytics on this site. If that changes, we will update this page and ask for your consent where the law requires it.'] },
      { heading: 'Your control', paragraphs: ['You can clear cookies and site data in your browser at any time. If you block the sign-in cookie, you will not be able to stay signed in.'] },
    ],
  },
}
