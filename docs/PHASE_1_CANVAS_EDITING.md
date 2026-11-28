# Phase 1 — Workflow canvas editing

## Implementation

The existing React Flow editor and workflow draft store remain the single canvas implementation. This change fixes data-loss and history-isolation defects rather than introducing another editor or state store.

- Undo/redo history is scoped to the selected workflow. Switching workflows clears the previous workflow's undo/redo stacks and in-memory clipboard, so history cannot restore a definition from another workflow.
- Multi-select drag now persists the final positions of every selected node, not only the node React Flow reports as the drag initiator. Live position broadcasts and committed position broadcasts cover the whole moved selection.
- Copy writes the selected nodes and only edges internal to that selection to the LaylaFlow clipboard format.
- Paste reads a LaylaFlow graph from the system clipboard when browser permissions allow, falling back to the in-memory clipboard when access is denied.
- Clipboard parsing is bounded and validates graph shape, node IDs, finite positions, data objects, edge IDs and edge endpoints before accepting external clipboard data.
- Pasting generates fresh node and edge IDs, remaps internal connections, offsets positions, and selects the newly pasted nodes. Edges to nodes outside the copied selection are intentionally not copied.
- Auto-layout continues to use the existing deterministic DAG layout helper; workflow node/edge identity and graph semantics are preserved.

## Files changed

- `src/lib/canvas-editing.ts`
- `src/components/canvas/canvas-editor.tsx`
- `src/__tests__/60-canvas-editing.test.ts`

## Verification

- Added tests for malformed/oversized clipboard payloads, duplicate and dangling graph references, fresh ID generation, internal-edge remapping, position offsets and preservation of node data.
- Phase 1 replay changes and the new `0054_explainable_execution_checkpoints.sql` migration passed the latest completed CI quality job and disposable PostgreSQL integration job (run `42081370350`).
- This canvas change was committed after that run; its own lint, type-check, unit test and build verification is pending the CI run for its commit.
- Authenticated browser E2E and production smoke remain skipped when their deployment/authentication secrets are unavailable.
