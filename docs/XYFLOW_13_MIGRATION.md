# @xyflow/react 12 to 13 migration plan

Status: not started. Dependabot PR #35 was closed unmerged because the bump fails typecheck.
Dependabot is set to ignore major updates of this package until this plan is done.

## What breaks (confirmed with tsc on 13.1.0)

1. `onNodesChange` and `onEdgesChange` handlers. In v13 the types are changesets
   (`NodeChangeset`, `EdgeChangeset`), not plain arrays of changes.
   - `src/components/canvas/canvas-editor.tsx` around lines 1040 to 1067 (alignment guides wrap
     `onNodesChange`), 1505 (edge changes) and 1844 to 1845 (props passed to `<ReactFlow />`).
2. `useStore` is no longer exported. v13 splits it into `useNodesStore`, `useViewportStore`,
   `useConnectionStore`.
   - `src/components/canvas/flow-edge.tsx` lines 117, 118 and 140 read `nodeLookup` and `nodes`.
3. Other files import from the package and still need a type check after the change:
   `connection-line`, `custom-nodes`, `canvas-chrome`, overlays, and everything under
   `src/features/workflow-canvas/`.

## Steps

1. Read the v13 release notes and the changeset helpers (`getForNode`, `applyChanges`) before coding.
2. Upgrade in a single commit with the lockfile (Bun 1.3.4 only).
3. Rewrite the change handlers so the alignment guide logic works on the changeset, then confirm
   drag, multi-select drag, delete and undo behave as before.
4. Replace the `useStore` selectors in `flow-edge.tsx` with `useNodesStore` equivalents.
5. Run `tsc`, the full test suite and the build.

## Test before shipping (needs a browser, cannot be proven by unit tests)

- Drag, multi-drag, snap and alignment guides
- Connect nodes, delete edges, edge labels and typed edges
- Overlays: blast radius, circuit breaker, review, annotations
- Undo and redo, zoom, minimap, node suggestions
- Run the browser E2E (`e2e-browser.cjs`) once CI is available

## Rollback

Revert the single upgrade commit. No data format changes are involved.
