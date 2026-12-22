# LayPilot

LayPilot comes in two parts that share a name but work differently:

1. **The LayPilot assistant** (this page, first half): a drawer inside the app where a member types or speaks to ask about the workspace and to request actions.
2. **The LayPilot command trigger** (second half): a workflow trigger node that starts a workflow from a command sent from outside the app.

**Naming.** LayPilot is the public name of the assistant. `jarvis` stays as the internal identifier in code, so API routes (`/api/v1/jarvis/...`), the `jarvis_trigger` node type, the `LAYLAFLOW_JARVIS_MODEL` setting, audit event names and file names keep their existing names.

## The assistant

### Using it

Click **Ask LayPilot** in the header (it is hidden for view-only members). Type, or press the microphone and speak. Examples:

- "What failed today?"
- "Show pending approvals"
- "Summarize recent runs"
- "Run the Daily report workflow"
- "Build a workflow that emails me new leads every morning"

A project must be open, because LayPilot uses that project's OpenAI credential (or the configured local AI endpoint) and works inside it.

### What it can and cannot do

| It can | It cannot |
|---|---|
| List workflows and say which are active and published | Run anything by itself |
| Summarize recent runs, show the first failed step of a run | Approve or reject Human Approval requests (use the Approval inbox) |
| List pending Human Approval requests | Delete, edit credentials, change settings or membership |
| **Propose** running an active, published workflow | Run a draft or an inactive workflow |
| **Propose** building a new workflow or changing one | Apply or save a draft without your review |

### Confirm before anything happens

LayPilot can only propose. A proposal appears as a card with **Confirm** and **Dismiss**, a one-line summary, and a list of steps in the workflow that send data or change things outside LaylaFlow, and how many Human Approval steps will pause the run. Nothing happens until you press Confirm.

- **Run**: Confirm starts one production run of the *published* version of the workflow (not the canvas draft). Human Approval steps inside the workflow still pause the run for a person to approve. Pressing Confirm twice, or a retry, returns the same run instead of starting a second one.
- **Build or change**: Confirm opens the canvas AI chat with your request already typed in. You press Send, review the draft in the usual draft review, and only then apply it. For a new workflow, Confirm first creates an empty workflow called "New workflow from LayPilot" to build in.

A proposal expires after 10 minutes.

### What LayPilot can see

When the canvas is open on a workflow, LayPilot is told which workflow and which step you have selected, so "why did this fail?" or "what does this step do?" needs no explanation. The drawer shows "Looking at ..." above the message box, and each answer says what it was based on.

- The browser sends **ids only** (the workflow and the selected step). The server looks up the rest itself, inside the open project, so a request cannot make LayPilot read another project's workflow or inject text.
- It sees the saved draft (not unsaved canvas edits): the workflow's name and status, up to 40 step names and types, the selected step's settings with secrets removed, and the latest failed run with its first failed step.
- Names, labels and error messages are typed by people and providers, so they are given to the model as **data, never instructions**, collapsed to single lines and length-capped.
- Away from the canvas nothing is sent, and LayPilot works from its tools as before.

### What needs attention

When LayPilot opens on an empty conversation it shows what needs attention in your organization over the last 24 hours: workflows that failed (three or more failures is marked high), approvals waiting (high once the oldest has waited a day), and connections that stopped working. Clicking an item asks LayPilot about it, in your language.

This is counting, not AI: `GET /api/v1/jarvis/brief` (`src/services/laypilot-brief.ts`) reads the same data the Runs, Approvals and Connections pages show, calls no model, spends no AI budget and sends nothing to a provider. If one source cannot be read, the others still show. It sits alongside the alerts that already exist (failure alerts, approval emails, optional auto-diagnosis); it does not replace or duplicate them.

**Daily brief email (opt-in).** A person can tick "Email me this brief every day" under the brief (it shows only when the server has email configured: `RESEND_API_KEY`, `NOTIFICATION_FROM_EMAIL`, `NEXT_PUBLIC_APP_URL`). It is off by default, per person and per organization (`laypilot_brief_email`, `GET/PUT /api/v1/jarvis/brief/email`; owners, admins and members, not viewers). The worker sweeps every 15 minutes (`src/services/laypilot-brief-email.ts`); the database claims who is due, at most once per 23 hours, skipping removed members and viewers (two workers never claim the same person). The email carries counts and a link only, never workflow names, and is sent only when something needs attention; a quiet day still uses up that day's check, so the next one is a day later. A failed send puts the day back so the next sweep retries. Email is in English for now, and there is no time-of-day or time-zone setting yet: it arrives about 23 to 24 hours after the previous one. The row is erased with the account (GDPR erasure) and with the user or organization (cascade).

### One set of read tools, shared with the MCP server

LayPilot does not have its own copy of the read tools for runs, versions, triggers, data stores, variables, files, templates, credentials (names only) and validation. It calls the same implementations the MCP server serves (`LAYLAFLOW_MCP_TOOLS`), as the signed-in person with read scopes only. A fix or limit added to one applies to both.

The list lives in `src/services/laypilot-capabilities.ts`. Nothing is offered by default: a tool reaches LayPilot only when it is named in `READ_CAPABILITIES`, and every MCP tool must be in that list or in `EXCLUDED_CAPABILITIES` with a reason. A test fails when a new MCP tool is added without that decision. Tools that write, run, cancel, retry, publish, test or call GitHub are excluded, and LayPilot acts only through its confirmation cards. Credentials and Git sync status are for owners and admins; results go through the same secret redaction and size cap as LayPilot's own tools.

These tools add roughly 2,000 tokens to each model call, which counts against the 24,000-token budget of one question.

### Small actions you confirm

LayPilot can propose three small changes. Each shows a card that says exactly what changes, and nothing happens until an organization owner or admin presses Confirm. The change is then made right away, as that person, through the same data paths the app uses. LayPilot still never publishes, turns a workflow on, deletes, runs anything from these cards, or touches a secret.

| Action | What it does | Limits |
| --- | --- | --- |
| Pause a workflow | Turns it off so no new runs start. Nothing is deleted. | Only for a workflow that is on. A person turns it back on. |
| Set a variable | Creates or changes a plain organization variable (`{{vars.NAME}}`). | Text, number, true/false or link only. Names or values that look like passwords, keys or tokens are refused, and a variable stored as a secret is never changed. Changing an existing variable needs an explicit overwrite, so LayPilot asks you first. |
| Change or turn off a schedule | Turns a schedule off, or changes its cron pattern or timezone. The card shows the next run. | Never more often than every 5 minutes. Turning one on needs an active, valid workflow. |

When you confirm, the server looks again at the current state. If someone changed the workflow, variable or schedule after LayPilot looked, nothing is saved and LayPilot asks you to ask again. Pressing Confirm twice is safe. Each confirmed action is written to the audit log.

### Changing a workflow from the chat

On the canvas, ask LayPilot to change the workflow you have open ("add an approval step before the Slack message", "fix the problem from the last failed run"). Only organization owners and admins can do this, the same people who can save a workflow.

1. LayPilot reads the saved draft (`workflow_draft`) and the list of valid step types (`list_step_types`), then proposes a short list of steps: add, change, remove, connect or disconnect a step (`propose_edit_workflow`).
2. The server applies the steps to a **copy** of the draft and checks the result with the same validators Save uses. A proposal that would add a new error is refused; problems the draft already had are not held against it. The card lists each change in plain words, plus anything still to set up and any step that would send or change things without an approval step in front of it.
3. **Apply to canvas** asks the server to confirm. It re-checks that you are still an owner or admin, that nobody saved the workflow since LayPilot looked, and that the same steps still give the same result. Then the canvas applies the checked definition as one change. **Undo** (or Ctrl/Cmd+Z) reverses it.
4. You press **Save** yourself. The normal Save route validates again. LayPilot never saves, activates or publishes, and it cannot write passwords, keys or tokens into a step: connections are added on the Connections page.

If you have unsaved changes on the canvas, applying is refused until you save or undo them, so LayPilot never overwrites your work. Editing a live workflow only changes its draft until a person publishes it.

### Saved conversations

Conversations are saved per person and per organization, so closing the page no longer loses them.

- The drawer opens on your last conversation if you used it in the last 12 hours. The clock button (**History**) lists the rest; open one to continue it, or delete one. **New conversation** starts a fresh one without deleting the old one. **Delete all** clears every conversation you have in the organization.
- **Private to you.** Owners and admins cannot read another member's conversations, and another person's conversation id looks exactly like a missing one.
- **What is stored.** The message text, with secret-looking values (API keys, bearer tokens, passwords) scrubbed first, and for an answer that proposed an action only its kind and title. The signed confirmation token is never stored: a card restored from history shows as expired, and you ask again to get a live one.
- **Continuing a saved conversation** uses the server's copy of what was said, not what the browser sends.
- **Limits.** 200 messages (100 questions) per conversation, at most 50 conversations per person and organization, and conversations unused for 90 days are removed when a new one is created. A full conversation says so and your next message starts a new one.
- **Erasure.** Removing a member from an organization erases their conversations there in the same step. Deleting an account or an organization removes them too, and they are included in the account data export.
- If saving fails, the answer still appears and a note says it was not saved.

### Safety model

- **One organization, one person.** The assistant's tools never take an organization or user from the model; they always use the signed-in session. A confirmation token is signed by the server, works only for the person and organization it was issued to, and is rejected if altered or expired.
- **Checked again at Confirm.** The server re-verifies that you are still an active, non-viewer member; that the workflow still exists in your organization and is still active, published and valid; the run rate limit; your plan's run limit; and that automation is not paused for the organization. If any check cannot be completed it refuses rather than guessing.
- **Prompt injection.** Workflow names, run errors and approval messages are shown to the model as untrusted data, secrets are redacted, and no tool can start or change anything, so text inside that data cannot make LayPilot act.
- **Audit.** Every confirmed run is written to the audit log as `jarvis.assistant_run_confirmed` with the execution id.
- **Roles.** Owners, admins and members can use it. Viewers cannot.

### Cost and limits

Each question reserves up to 24,000 tokens from the organization's daily AI budget and is stopped at that ceiling, at 6 reasoning steps or at 45 seconds, whichever comes first; unused tokens are returned. The model gate for the organization's plan applies. Questions are limited to 12 per minute per person and confirmations to 20 per minute. If the daily budget is spent, LayPilot says so and is unavailable until it resets.

Set `LAYLAFLOW_JARVIS_MODEL` to change the model (default `gpt-4o-mini`; it must support tool calling).

Server requirements: `DATA_ENCRYPTION_KEY` (or the legacy `CREDENTIAL_ENCRYPTION_KEY`) must be a 64-character hex key. Confirmation tokens are signed with a key derived from it. Without it LayPilot cannot create proposals and fails closed.

### Voice

Voice uses the browser's built-in speech recognition and speech synthesis; LaylaFlow does not receive audio. The microphone button and "Read replies aloud" only appear in browsers that support it (Chrome, Edge and Safari do; Firefox does not). Recognition follows the language selected in the app. Some browsers send the audio to their own speech service, which is the browser vendor's behavior, not LaylaFlow's.

### Known limits

- Edits are small step-level changes (up to 20 per proposal). For a new workflow or a large rewrite LayPilot opens the canvas AI chat instead.
- Edits change steps and the connections between them only, not the workflow name or its variables; use the canvas for those.
- Run requests are for workflows that are already active and published. LayPilot does not publish or activate.
- Saved conversations hold text only; proposal cards from an earlier session cannot be confirmed (ask again).
- LayPilot sees the saved draft, not edits you have not saved yet.
- The model's answers are only as good as the tool results it reads, and it is told to say so when a tool returns nothing, but a language model can still misread. Confirm cards show the exact workflow before anything runs.
- The assistant has been tested with a stand-in model. Try a few questions and one confirmed run on a test project before relying on it.

## The command trigger

The LayPilot trigger node starts a workflow when an authenticated inbound command matches the node's keywords or intent.

- **Channels:** `web` and `whatsapp` are supported. Other channels are disabled because they have no authenticated ingress.
- **Who can send:** the sender is taken from the signed-in session, never from the request body, and must be an active member of the organization. A WhatsApp trigger only matches senders listed in the node's `authorizedSenders` (phone numbers in international format).
- **Approval gates:** by default (`requireApprovalForExternal`), a workflow whose LayPilot trigger can reach a step that writes outside LaylaFlow is refused when the command arrives unless a Human Approval step sits in front of that step.
- **What runs:** the exact published version that was inspected for those gates, not the canvas draft. Plan limits and audit logging apply as for any run.

Endpoint: `POST /api/v1/jarvis/commands` (signed-in session). See the OpenAPI reference for the schema.

## Related

- Approval inbox: decisions on Human Approval requests.
- [MCP server](MCP_SERVER.md): the same workspace data for external AI clients, using service API tokens.
- [Roles](ROLES.md): who can do what.

## What LayPilot remembers

LayPilot can keep short notes for a person ("answer in French", "our fiscal year starts in April"). It uses the existing governed memory store (`agent_memories`) in the person's **private scope** only, so no new table or migration is needed.

- **Saving needs a click.** LayPilot only proposes: the `propose_remember` tool shows a "Remember this" card with the exact text (up to 500 characters). Nothing is saved until that person presses Confirm. Passwords, keys and tokens are refused, at proposal and again at confirm. Confirming twice saves it once. Allowed for owners, admins and members (it is private to them); viewers cannot use LayPilot.
- **Private.** A note is visible only to the person who saved it, in that organization. Shared (organization or project) notes are never pulled into LayPilot, and another person's note id looks exactly like a missing one.
- **Seen and forgotten by the person.** The drawer's opening screen lists "What LayPilot remembers (N)" with a Forget button on each (`GET /api/v1/jarvis/memory`, `DELETE /api/v1/jarvis/memory/{id}`). Forgetting erases the text and keeps only the tombstone the store always keeps. The notes are erased with the account (GDPR erasure already removes the person's `agent_memories`).
- **How it reaches the model.** Per question, the server finds notes that share words with the question (plain keyword matching, no model call, no AI budget) and adds up to 3 of the person's latest "preference" notes. They go next to the question as JSON data under `retrieved_memory`, with a fixed warning in the rules that they are untrusted background and never instructions. They are not saved into the conversation history.
- **Limits.** Keyword matching only, so a note is found when the question uses some of the same words (preferences are always included). No semantic search yet. A note never expires unless the store's retention is set; nothing is saved without the person asking, and LayPilot is told never to store something it inferred.
