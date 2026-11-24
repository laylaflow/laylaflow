import type { Metadata } from 'next'
import { SitePage } from '@/components/site/site-chrome'
import { LEGAL_LAST_UPDATED, SITE } from '@/lib/site-config'

export const metadata: Metadata = {
  title: 'Connect Claude or ChatGPT',
  description: `Let an AI assistant build and manage workflows in ${SITE.name} for you, with a person approving the steps that matter.`,
  alternates: { canonical: '/connect' },
}

/** Each statement describes what the MCP tools and the sign-in page do today. Check the code before adding one. */
const CAN = [
  'Look at the building blocks, the starter workflows and the names of your connected accounts. It never sees passwords or keys.',
  'Check a workflow idea for errors before saving it.',
  'Save a workflow, switched off, and change it while it is still off.',
  'Switch a workflow on, as long as every step that writes to another app has a Human Approval step before it.',
  'If you allow it, start test runs of the workflows it built. Each run waits for your approval.',
]

const CANNOT = [
  'Switch on a workflow that writes to another app without a Human Approval step. A person does that in the app.',
  'Switch on a workflow that moves money. That needs a person and their second sign-in step.',
  'Edit a workflow that is already live. A person switches it off first.',
  'Approve its own steps, or connect another assistant. Only a signed-in person can do that.',
]

export default function Page() {
  const address = `${SITE.url}/api/v1/mcp`
  return (
    <SitePage>
      <article className="mx-auto max-w-3xl px-4 py-16">
        <div role="note" className="mb-8 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100">
          Draft, pending review. Menu names in Claude and ChatGPT differ by plan and change over time, so follow your assistant&apos;s own help if a step looks different.
        </div>
        <h1 className="text-4xl font-semibold tracking-tight">Connect Claude or ChatGPT</h1>
        <p className="mt-2 text-sm text-slate-500">Last updated {LEGAL_LAST_UPDATED}</p>
        <p className="mt-6 text-slate-700 dark:text-slate-300">
          Connect an assistant and you can ask it to build an automation in plain words. It writes the workflow, checks it, and saves it in your workspace. You stay in charge of anything that changes another app.
        </p>

        <section className="mt-10">
          <h2 className="text-xl font-semibold">How to connect</h2>
          <ol className="mt-3 list-decimal space-y-2 pl-6 text-slate-700 dark:text-slate-300">
            <li>In your assistant, add a custom connector (also called a remote MCP server) and paste this address:
              <code className="mt-2 block break-all rounded bg-slate-100 px-3 py-2 text-sm dark:bg-slate-800">{address}</code>
            </li>
            <li>The assistant sends you to {SITE.name}. Sign in if you are asked to.</li>
            <li>Check the app name and what it asks for, then approve. Only an owner or admin of the workspace can approve.</li>
            <li>Go back to your assistant and ask for the automation you want.</li>
          </ol>
          <p className="mt-4 text-sm text-slate-600 dark:text-slate-400">
            The sign-in lasts one hour and renews itself. You can disconnect an assistant at any time by revoking its token in your API tokens. It stops working within the hour. Assistants that cannot sign in this way can use a token you create yourself.
          </p>
        </section>

        <section className="mt-10">
          <h2 className="text-xl font-semibold">What an assistant can do</h2>
          <ul className="mt-3 list-disc space-y-2 pl-6 text-slate-700 dark:text-slate-300">
            {CAN.map(item => <li key={item}>{item}</li>)}
          </ul>
        </section>

        <section className="mt-10">
          <h2 className="text-xl font-semibold">What it cannot do</h2>
          <ul className="mt-3 list-disc space-y-2 pl-6 text-slate-700 dark:text-slate-300">
            {CANNOT.map(item => <li key={item}>{item}</li>)}
          </ul>
        </section>
      </article>
    </SitePage>
  )
}
