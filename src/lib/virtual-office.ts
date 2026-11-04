import { z } from 'zod'

export const VirtualOfficeDeskUpdateSchema = z.object({
  expectedRevision: z.number().int().min(1).max(2_147_483_647),
  positionX: z.number().int().min(0).max(11),
  positionY: z.number().int().min(0).max(99),
  assignedWorkflowId: z.string().min(1).max(200).nullable(),
})

export type VirtualOfficeDeskUpdate = z.infer<typeof VirtualOfficeDeskUpdateSchema>
