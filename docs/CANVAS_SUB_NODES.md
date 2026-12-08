# Canvas sub-nodes (Chat Model, Memory and Tools)

An AI step has three plug-in ports under it. A sub-node is a small round node you plug into a port, joined by a dashed
connector. This is how the canvas shows what the AI step is using, instead of hiding it in a settings panel.

| Port | Plugs in | What it sets on the step |
| --- | --- | --- |
| Chat Model | `chat_model` | provider, model, credential, temperature, max tokens |
| Memory | `memory` | recall settings: which notes (organization, this project, or both) and the most notes to recall (1 to 8) |
| Tools | `tool` | one lent project credential each (up to 5): the step may read from that app, and may ask for a change if the Tool allows it |

Chat Model and Memory take one sub-node each; Tools takes up to five. A sub-node belongs to one step. Both are checked while you drag and again when the workflow is
saved or run (`src/lib/sub-nodes.ts`).

## How it runs

A sub-node is never run. Before the engine or the validators see a workflow, `foldAttachments` copies each sub-node's
values onto its step and removes the sub-nodes and their connections. So every existing rule (model policy, budgets,
credential checks) applies to the plugged-in values with no special case, and stored workflows keep their shape. A step
with nothing plugged in behaves exactly as before.

## Memory: what it can and cannot do

Memory recalls notes from the governed store that agent memory already uses (Settings, Agent memory). It does not add a
second store. Compared with the agent, a workflow's recall is stricter:

- **Read-only.** A workflow run never creates, changes or deletes a note.
- **No private notes.** A run is not one person's chat (it may start from a webhook), so only organization notes and notes
  of the workflow's own project are used. Other projects and other organizations are never read.
- **Only approved, current notes.** Pending, deleted and expired notes are skipped.
- **Off unless the organization turned agent memory on.** A step with a Memory plugged in is refused with
  `AGENT_MEMORY_DISABLED` when it is off, and with a retryable `MEMORY_UNAVAILABLE` when memory cannot be read. It never
  quietly runs without the notes it was asked to use.
- **Notes are data, not instructions.** They go into the user turn as JSON; only a fixed sentence about them goes into the
  system prompt.
- Recall settings exist only through a plugged-in Memory node. The fold removes any `memoryRecall` written straight onto a step.
- The budget estimate adds room for the recalled notes, so the daily and monthly limits count them.
- The step's output lists the ids of the notes it used (`memoryIds`), so a run can be traced to its notes.

Matching is keyword overlap plus recency, the same as the agent. It is not semantic search.

## Tools: what they can and cannot do

A Tool lends one saved project credential (GitHub, Notion, Google Sheets, Gmail, Airtable or Stripe) to the AI step. The
step then runs a short loop (6 rounds unless the step says otherwise, never more than 10) instead of one model call. It
uses the same tool broker and organization tool policy as the agent, with these rules:

- **Reads go through the broker's reviewed read operations only.** Nothing else is offered to the model.
- **A change is only ever a proposal.** If the Tool's "allow change requests" switch is on and the organization policy allows
  proposals, the model gets a propose-only tool. A second person must approve the proposal before anything happens, exactly as
  for agent proposals. The workflow never writes directly.
- **The tools act as a person: whoever last saved the workflow, and only while they are an active owner or admin.** This is the
  same bar as lending credentials to an agent. If a member later saves the workflow, or the saver is removed or demoted, the step
  is refused with a clear reason; it never borrows an earlier admin's access.
- **Organization tool policy applies:** allowed integrations, per-integration resource limits, the shared call cap, the iteration cap.
- **The model policy is re-read before every later model request**, and the loop stops at the tokens reserved for the step.
- **Budget:** the step reserves for every round of the loop up front. The loop never settles the budget itself; the engine
  settles the step once, using the usage the loop reports (including provider request ids, even for a failed loop).
- **Recorded:** each run writes a durable run record with a secret-free decision trail, and each tool call writes an audit row.
  The step's output lists tool names only, never arguments or results.
- **Failed loops are not retried,** because a retry could repeat a proposal. A failure before anything ran (policy or database
  unavailable) is retryable.
- Works with OpenAI and Anthropic models. The save-time check flags other models and any Tool without a credential.

## Templates that use the plug-ins

Three free starter templates show the plug-ins working from the first click: a support reply with Memory (`ai-support-reply-with-memory`), a PR reviewer with a GitHub Tool that may propose an issue (`github-pr-reviewer-with-tool`), and an ops research assistant with a Chat Model, Memory and two Tools (`ops-research-assistant-all-plugins`). Each posts to Slack only after a person approves.

- A template ships no key or connection. A Tool carries an `integration` hint (for example `github`) so Finish setup can ask for the right connection before any credential exists.
- Finish setup asks for the plugged-in Chat Model's key, not the AI step's own, and one connection per Tool app. Memory needs no setup, but the organization must have agent memory switched on.
- The gallery counts steps and connections only; plug-ins are not counted as steps.
- Limit: the templates are tested with a stubbed model, not a real one, so tool choices by a live model are not yet shown.

## Honest limits

- Tools cover the six integrations that have reviewed read operations, and no MCP tools yet. There is no per-tool picker: a
  Tool lends the credential's reviewed operations.
- The loop's matching is the model's own choice of tool; there is no real-model evidence yet that it picks well (no OpenAI key, so
  only a stubbed model has been used).
- Tools act as the last saver, so a workflow that a member edits stops using tools until an owner or admin saves it again.
- A Memory never saves anything. Letting a workflow suggest notes for review is possible later, but is not built.
- The gallery and Finish setup support Chat Model, Memory and Tool sub-nodes. Setup reads the attached nodes directly to determine model providers and app connections; workflow execution folds those attachments into the AI step before validation and execution.
- Dragging a connection onto a port is covered by unit tests of the rules; the browser check uses the "+" buttons.

## Tests

`156` (Chat Model: folding, mistakes, validators, the provider actually called), `157` (cost chip, layout, copy and paste,
typed edges, canvas wiring), `158` (Memory: folding, governance at run time against an in-memory database, budget,
layout), `159` (Tools: folding, who the tools act as, policy limits, proposals only, call and iteration caps, model re-check,
budget; 37 checks, 22 deliberate breakages all caught), and the browser spec `scripts/browser-agent-ui/canvas-subnodes.cjs`
(24 checks on the real canvas page).
- `160-sub-node-templates.test.ts` covers the three templates, setup, folding, inserting, sharing and the gallery listing; `templates-subnodes.cjs` runs the gallery to Finish setup flow in a browser.
