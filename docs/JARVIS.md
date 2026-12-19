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

- Edits to an existing workflow go through the canvas draft review, not directly from the chat.
- Run requests are for workflows that are already active and published. LayPilot does not publish or activate.
- The conversation is kept in the open drawer only; closing the page clears it.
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
