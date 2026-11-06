import { z } from 'zod'
import type { SupabaseClient } from '@supabase/supabase-js'

/** Columns that exist on `public.virtual_offices` (see migration 0053). */
const VIRTUAL_OFFICE_COLUMNS = 'id, org_id, name'

export interface VirtualOfficeRow {
  id: string
  org_id: string
  name: string
}

/**
 * Return the organization's virtual office, creating it on first use.
 *
 * `ignoreDuplicates` makes the upsert return no row when the office already
 * exists, so the existing row must be read back with a second query. That
 * query may only select columns that exist on the table.
 */
export async function ensureVirtualOffice(client: SupabaseClient, orgId: string): Promise<VirtualOfficeRow> {
  const { data: inserted, error: insertError } = await client
    .from('virtual_offices')
    .upsert({ org_id: orgId, name: 'Virtual Office' }, { onConflict: 'org_id', ignoreDuplicates: true })
    .select(VIRTUAL_OFFICE_COLUMNS)
    .maybeSingle()
  if (insertError) throw insertError
  if (inserted) return inserted as unknown as VirtualOfficeRow

  const { data: existing, error: selectError } = await client
    .from('virtual_offices')
    .select(VIRTUAL_OFFICE_COLUMNS)
    .eq('org_id', orgId)
    .maybeSingle()
  if (selectError) throw selectError
  if (!existing) throw new Error('Unable to initialize virtual office')
  return existing as unknown as VirtualOfficeRow
}

export const VirtualOfficeDeskUpdateSchema = z.object({
  expectedRevision: z.number().int().min(1).max(2_147_483_647),
  positionX: z.number().int().min(0).max(11),
  positionY: z.number().int().min(0).max(99),
  assignedWorkflowId: z.string().min(1).max(200).nullable(),
})

export type VirtualOfficeDeskUpdate = z.infer<typeof VirtualOfficeDeskUpdateSchema>
