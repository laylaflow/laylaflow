// Next.js static segment: /api/webhooks/office/intake takes precedence over
// the dynamic /api/webhooks/[path] dispatcher for this exact path, so the
// office trigger node's default endpointPath works verbatim. Share the same
// office intake implementation — one handler, two mounts, no duplication.
import { handleOfficeIntake } from '@/services/virtual-office/office-node-engine'

export const POST = handleOfficeIntake
