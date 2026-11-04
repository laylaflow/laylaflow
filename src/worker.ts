import { requireValidEnv } from '@/lib/env'
import { startExecutionWorker } from '@/services/execution-worker'
import { startStuckExecutionCleanup, stopStuckExecutionCleanup } from '@/services/stuck-execution-cleanup'
import { setupCrashRecovery, closeQueueManager } from '@/services/queue-manager'
import logger from '@/lib/logger'

requireValidEnv()
setupCrashRecovery()

await startExecutionWorker()
startStuckExecutionCleanup()

const shutdown = async () => {
  stopStuckExecutionCleanup()
  await closeQueueManager()
  process.exit(0)
}

process.on('SIGTERM', () => { void shutdown() })
process.on('SIGINT', () => { void shutdown() })

logger.info('FlowPilot execution worker is running')

await new Promise<void>(() => {})
