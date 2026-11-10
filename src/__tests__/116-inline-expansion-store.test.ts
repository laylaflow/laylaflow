/**
 * Inline expansion store — state behavior.
 *
 * Confirms the dedicated Zustand store correctly tracks which node is
 * expanded inline, supports expand/collapse/toggle, and only allows
 * one node to be expanded at a time.
 *
 * The presentation component (inline-node-editor.tsx) is integration-
 * level and exercised by E2E. This test file locks in the store contract
 * so a refactor cannot silently change the single-expansion semantics.
 */
import { describe, it, expect, beforeEach } from 'bun:test'
import { useInlineExpansionStore } from '@/lib/inline-expansion-store'

describe('useInlineExpansionStore', () => {
  beforeEach(() => {
    useInlineExpansionStore.getState().collapse()
  })

  it('starts with no node expanded', () => {
    expect(useInlineExpansionStore.getState().expandedNodeId).toBeNull()
  })

  it('expand sets the expanded node id', () => {
    useInlineExpansionStore.getState().expand('node-1')
    expect(useInlineExpansionStore.getState().expandedNodeId).toBe('node-1')
  })

  it('collapse clears the expanded node id', () => {
    useInlineExpansionStore.getState().expand('node-1')
    useInlineExpansionStore.getState().collapse()
    expect(useInlineExpansionStore.getState().expandedNodeId).toBeNull()
  })

  it('only one node can be expanded at a time — expanding a new node replaces the previous', () => {
    useInlineExpansionStore.getState().expand('node-1')
    expect(useInlineExpansionStore.getState().expandedNodeId).toBe('node-1')
    useInlineExpansionStore.getState().expand('node-2')
    expect(useInlineExpansionStore.getState().expandedNodeId).toBe('node-2')
    expect(useInlineExpansionStore.getState().expandedNodeId).not.toBe('node-1')
  })

  it('toggle expands a node when none is expanded', () => {
    useInlineExpansionStore.getState().toggle('node-1')
    expect(useInlineExpansionStore.getState().expandedNodeId).toBe('node-1')
  })

  it('toggle collapses when the same node is already expanded', () => {
    useInlineExpansionStore.getState().expand('node-1')
    useInlineExpansionStore.getState().toggle('node-1')
    expect(useInlineExpansionStore.getState().expandedNodeId).toBeNull()
  })

  it('toggle switches to a different node when another is expanded', () => {
    useInlineExpansionStore.getState().expand('node-1')
    useInlineExpansionStore.getState().toggle('node-2')
    expect(useInlineExpansionStore.getState().expandedNodeId).toBe('node-2')
  })

  it('collapse is a no-op when nothing is expanded', () => {
    useInlineExpansionStore.getState().collapse()
    expect(useInlineExpansionStore.getState().expandedNodeId).toBeNull()
  })
})
