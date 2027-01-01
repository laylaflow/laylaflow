import { supabaseAdmin, TABLES } from '@/lib/db'
import type { RestoreStore } from './backup-restore'

/** The production store: the same Supabase client the app uses (service role). */
export function supabaseRestoreStore(): RestoreStore {
  return {
    async projectOrgs(projectIds) {
      const map = new Map<string, string>()
      for (let i = 0; i < projectIds.length; i += 200) {
        const { data, error } = await supabaseAdmin.from(TABLES.projects).select('id, org_id').in('id', projectIds.slice(i, i + 200))
        if (error) throw new Error(`Projects could not be read: ${error.message}`)
        for (const p of (data ?? []) as Array<{ id: string; org_id: string }>) map.set(p.id, p.org_id)
      }
      return map
    },
    async existingWorkflows(ids) {
      const map = new Map<string, { projectId: string; version: number }>()
      for (let i = 0; i < ids.length; i += 200) {
        const { data, error } = await supabaseAdmin.from(TABLES.workflows).select('id, project_id, version').in('id', ids.slice(i, i + 200))
        if (error) throw new Error(`Workflows could not be read: ${error.message}`)
        for (const w of (data ?? []) as Array<{ id: string; project_id: string; version: number }>) map.set(w.id, { projectId: w.project_id, version: w.version })
      }
      return map
    },
    async insertWorkflow(row) {
      const { error } = await supabaseAdmin.from(TABLES.workflows).insert(row)
      if (error) throw new Error(error.message)
    },
    async updateWorkflow(id, patch) {
      const { error } = await supabaseAdmin.from(TABLES.workflows).update(patch).eq('id', id)
      if (error) throw new Error(error.message)
    },
  }
}
