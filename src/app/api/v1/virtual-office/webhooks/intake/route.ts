import { handleOfficeIntake } from '@/services/virtual-office/office-node-engine'

// POST /api/v1/virtual-office/webhooks/intake — the office intake webhook.
// Public (no session): the trigger node's endpointPath + optional secret
// header decide who may land a payload at DESK-01. Starts a graph run
// (fixed pipeline when the org has no usable graph).
export const POST = handleOfficeIntake
