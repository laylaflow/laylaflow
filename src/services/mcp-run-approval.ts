import { startExecution } from '@/services/execution-engine'

/** The one place an approved MCP run starts. A property so tests can observe it without starting a real execution. */
export const runApprovalDeps: { start: typeof startExecution } = { start: startExecution }
