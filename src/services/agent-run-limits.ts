/** Longest a whole agent run (all model attempts together) may take. Each provider request also has its own 5-minute limit. */
export const AGENT_RUN_DEADLINE_MS = 15 * 60_000
