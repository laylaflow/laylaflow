import { requireValidEnv } from '@/lib/env'
import { startExecutionWorker } from '@/services/execution-worker'
import { startStuckExecutionCleanup, stopStuckExecutionCleanup } from '@/services/stuck-execution-cleanup'
import { startAgentMemorySweep, stopAgentMemorySweep } from '@/services/agent-memory-sweep'
import { closeQueueManager } from '@/services/queue-manager'
import logger from '@/lib/logger'

requireValidEnv()
await startExecutionWorker()
startStuckExecutionCleanup()
startAgentMemorySweep()

let shutdownPromise: Promise<void> | null = null

const shutdown = (): Promise<void> => {
  if (!shutdownPromise) {
    shutdownPromise = (async () => {
      stopStuckExecutionCleanup()
      stopAgentMemorySweep()
      try {
        await closeQueueManager()
        process.exit(0)
      } catch (error) {
        logger.error({ error }, 'Worker graceful shutdown failed')
        process.exit(1)
      }
    })()
  }
  return shutdownPromise
}

process.on('SIGTERM', () => { void shutdown() })
process.on('SIGINT', () => { void shutdown() })

logger.info('FlowPilot execution worker is running')

await new Promise<void>(() => {})
