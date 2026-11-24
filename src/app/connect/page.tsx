import type { Metadata } from 'next'
import { SitePage } from '@/components/site/site-chrome'
import { SITE } from '@/lib/site-config'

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
        <h1 className="text-4xl font-semibold tracking-tight">Connect Claude or ChatGPT</h1>
        <p className="mt-2 text-sm text-slate-500">Steps checked against the Claude and ChatGPT documentation on 24 November 2026. Menu names change from time to time.</p>
        <p className="mt-6 text-slate-700 dark:text-slate-300">
          Connect an assistant and you can ask it to build an automation in plain words. It writes the workflow, checks it, and saves it in your workspace. You stay in charge of anything that changes another app.
        </p>

        <section className="mt-10">
          <h2 className="text-xl font-semibold">How to connect</h2>
          <p className="mt-3 text-slate-700 dark:text-slate-300">You need this address in either assistant:</p>
          <code className="mt-2 block break-all rounded bg-slate-100 px-3 py-2 text-sm dark:bg-slate-800">{address}</code>

          <h3 className="mt-6 text-lg font-medium">In Claude</h3>
          <ol className="mt-2 list-decimal space-y-2 pl-6 text-slate-700 dark:text-slate-300">
            <li>Open <strong>Customize</strong>, then <strong>Connectors</strong>. Click <strong>Add</strong>, then <strong>Add custom connector</strong>.</li>
            <li>Enter a name, paste the address above, and continue. Leave the sign-in options on their defaults.</li>
            <li>Claude sends you to {SITE.name}. Sign in if asked, check the app name and what it asks for, and approve.</li>
            <li>In a chat, click <strong>+</strong>, choose <strong>Connectors</strong>, and switch {SITE.name} on.</li>
          </ol>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">On a Team or Enterprise plan, an owner of the Claude organization adds the connector first, under Organization settings, then Connectors. Members then click Connect.</p>

          <h3 className="mt-6 text-lg font-medium">In ChatGPT</h3>
          <ol className="mt-2 list-decimal space-y-2 pl-6 text-slate-700 dark:text-slate-300">
            <li>Open ChatGPT&apos;s plugins page and click the plus button, then <strong>Add custom MCP server</strong>.</li>
            <li>Enter a name and paste the address above as the server URL. Set authentication to <strong>OAuth</strong>.</li>
            <li>Read the warning, confirm, and create it. Then install it from your plugins.</li>
            <li>The first time you use it, you are sent to {SITE.name} to sign in and approve.</li>
          </ol>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">Your workspace settings in ChatGPT can limit who may add custom servers.</p>

          <p className="mt-4 text-slate-700 dark:text-slate-300">Only an owner or admin of your {SITE.name} workspace can approve the connection.</p>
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
