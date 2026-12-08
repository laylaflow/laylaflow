// The private office intake address: /api/webhooks/office/intake/<private code>.
// The code identifies the office, so a payload can only ever land in the office that owns it.
import { handleOfficeIntake } from '@/services/virtual-office/office-node-engine'

export const POST = handleOfficeIntake
