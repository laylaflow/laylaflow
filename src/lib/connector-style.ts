/** LaylaFlow Flight Path connector identity. */
export const CONNECTOR_FROM = '#4f46e5'
export const CONNECTOR_TO = '#14b8a6'
export const CONNECTOR_FAILED = '#e11d48'
export const CONNECTOR_TRUE = '#0d9488'
export const CONNECTOR_FALSE = '#e11d48'
export const CONNECTOR_APPROVED = '#059669'  // emerald-600 — the "approved" branch of a Human Approval node
export const CONNECTOR_REJECTED = '#e11d48'  // rose-600 — the "rejected" branch of a Human Approval node
export const CONNECTOR_ERROR = '#f59e0b'    // amber-500 — the onError branch of a node with Continue on Error
export const CONNECTOR_CORNER_RADIUS = 14
/** Small paper-plane head, centred at its origin. */
export const PLANE_PATH = 'M7 0 L-6 -5.5 L-3 0 L-6 5.5 Z'

/** Violet identity reserved for AI, tool, memory and other attachment links. */
export const CONNECTOR_ATTACHMENT = '#8b5cf6'

/**
 * Decision-port and loop identity. A Human Approval step leaves through the
 * green approved port or the rose rejected port; a failed step that opted
 * into "Continue on Error" leaves through the amber error port; a revision
 * loop travelling backwards keeps the violet retry identity.
 */
export const CONNECTOR_APPROVED = '#16a34a'
export const CONNECTOR_REJECTED = '#e11d48'
export const CONNECTOR_ERROR = '#d97706'
export const CONNECTOR_RETRY = '#7c3aed'
