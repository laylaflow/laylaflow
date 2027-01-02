/**
 * Restore workflows from a verified workflow-export backup. Dry run by default.
 *
 * What it can do: bring back workflow definitions (a deleted workflow, or a definition that was overwritten by mistake).
 * What it cannot do: restore runs, credentials, approvals or any other database content. For those, restore a database
 * backup (docs/DISASTER_RECOVERY.md).
 *
 * Safety rules:
 *  - the backup must verify (structure, count, checksum) before anything is read from it;
 *  - every target project must belong to the organization named in the backup;
 *  - a workflow id that exists under another organization is never touched;
 *  - restored workflows are created INACTIVE, so no trigger fires until a person reviews and activates them;
 *  - an existing workflow is only replaced when `overwrite` is set, and then keeps a strictly higher version number.
 */
import type { BackupEnvelope, BackupWorkflow } from './backup-integrity'

export interface RestoreStore {
  /** org id of each project id that exists. */
  projectOrgs(projectIds: string[]): Promise<Map<string, string>>
  /** Existing workflows by id with their project and version. */
  existingWorkflows(ids: string[]): Promise<Map<string, { projectId: string; version: number }>>
  insertWorkflow(row: Record<string, unknown>): Promise<void>
  updateWorkflow(id: string, patch: Record<string, unknown>): Promise<void>
}

export type RestoreAction = 'create' | 'update' | 'skip_exists' | 'skip_foreign' | 'skip_no_project' | 'skip_bad_project'
export interface RestoreItem { id: string; name: string; action: RestoreAction; projectId: string | null }
export interface RestoreReport { applied: boolean; orgId: string; items: RestoreItem[]; counts: Record<RestoreAction, number>; failed: Array<{ id: string; message: string }> }

const emptyCounts = (): Record<RestoreAction, number> => ({ create: 0, update: 0, skip_exists: 0, skip_foreign: 0, skip_no_project: 0, skip_bad_project: 0 })

export async function restoreWorkflows(store: RestoreStore, envelope: BackupEnvelope, options: { apply: boolean; overwrite?: boolean; projectId?: string }): Promise<RestoreReport> {
  const workflows = envelope.workflows
  const projectFor = (wf: BackupWorkflow) => wf.project_id || options.projectId || null
  const existing = await store.existingWorkflows(workflows.map(w => w.id))
  const projectIds = [...new Set([...workflows.map(projectFor), ...[...existing.values()].map(e => e.projectId)].filter((p): p is string => Boolean(p)))]
  const orgs = await store.projectOrgs(projectIds)

  const items: RestoreItem[] = workflows.map(wf => {
    const projectId = projectFor(wf)
    if (!projectId) return { id: wf.id, name: wf.name, action: 'skip_no_project', projectId: null }
    if (orgs.get(projectId) !== envelope.orgId) return { id: wf.id, name: wf.name, action: 'skip_bad_project', projectId }
    const current = existing.get(wf.id)
    if (!current) return { id: wf.id, name: wf.name, action: 'create', projectId }
    // The id exists. It may only be touched when it already lives in this organization.
    if (orgs.get(current.projectId) !== envelope.orgId) return { id: wf.id, name: wf.name, action: 'skip_foreign', projectId }
    return { id: wf.id, name: wf.name, action: options.overwrite ? 'update' : 'skip_exists', projectId }
  })

  const counts = emptyCounts()
  for (const item of items) counts[item.action] += 1
  const failed: RestoreReport['failed'] = []
  if (options.apply) {
    const byId = new Map(workflows.map(w => [w.id, w]))
    for (const item of items) {
      const wf = byId.get(item.id)!
      try {
        if (item.action === 'create') {
          await store.insertWorkflow({
            id: wf.id, name: wf.name, description: wf.description ?? '', project_id: item.projectId, definition: wf.definition,
            version: wf.version ?? 1, published_definition: wf.published_definition ?? null, published_version: wf.published_version ?? null, is_active: false,
          })
        } else if (item.action === 'update') {
          const current = existing.get(item.id)!
          await store.updateWorkflow(item.id, {
            name: wf.name, description: wf.description ?? '', definition: wf.definition, published_definition: wf.published_definition ?? null,
            published_version: wf.published_version ?? null, version: Math.max(current.version + 1, wf.version ?? 1),
          })
        }
      } catch (err) {
        counts[item.action as 'create' | 'update'] -= 1
        failed.push({ id: item.id, message: err instanceof Error ? err.message : String(err) })
      }
    }
  }
  return { applied: options.apply, orgId: envelope.orgId, items, counts, failed }
}
