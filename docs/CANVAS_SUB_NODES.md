# Canvas sub-nodes (Chat Model and Memory)

An AI step has two plug-in ports under it. A sub-node is a small round node you plug into a port, joined by a dashed
connector. This is how the canvas shows what the AI step is using, instead of hiding it in a settings panel.

| Port | Plugs in | What it sets on the step |
| --- | --- | --- |
| Chat Model | `chat_model` | provider, model, credential, temperature, max tokens |
| Memory | `memory` | recall settings: which notes (organization, this project, or both) and the most notes to recall (1 to 8) |

A port takes one sub-node. A sub-node belongs to one step. Both are checked while you drag and again when the workflow is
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

## Honest limits

- The AI step still makes one model call. A Tool sub-node (read tools through the tool broker, writes as approval
  proposals) is not built yet.
- A Memory never saves anything. Letting a workflow suggest notes for review is possible later, but is not built.
- Templates do not use sub-nodes yet, and the template setup dialog does not fold them when it lists the providers a template needs.
- Dragging a connection onto a port is covered by unit tests of the rules; the browser check uses the "+" buttons.

## Tests

`156` (Chat Model: folding, mistakes, validators, the provider actually called), `157` (cost chip, layout, copy and paste,
typed edges, canvas wiring), `158` (Memory: folding, governance at run time against an in-memory database, budget,
layout), and the browser spec `scripts/browser-agent-ui/canvas-subnodes.cjs` (14 checks on the real canvas page).
