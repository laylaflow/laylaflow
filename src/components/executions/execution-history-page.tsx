'use client'

import { useState, useMemo } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { ArrowLeft, Eye, Inbox, Filter } from 'lucide-react'
import { useI18n } from '@/lib/i18n/provider'
import { useAppStore } from '@/lib/store'
import QueueOperationsPanel from '@/components/executions/queue-operations-panel'
import type { ExecutionStatus } from '@/lib/types'
import { Card } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

// ---- Status Config ----

const STATUS_CONFIG: Record<
  ExecutionStatus,
  { dotClass: string; bgClass: string; textClass: string; label: string }
> = {
  completed: {
    dotClass: 'bg-emerald-500',
    bgClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    textClass: 'text-emerald-600',
    label: 'Completed',
  },
  running: {
    dotClass: 'bg-teal-500',
    bgClass: 'bg-teal-50 text-teal-700 border-teal-200',
    textClass: 'text-teal-600',
    label: 'Running',
  },
  failed: {
    dotClass: 'bg-rose-500',
    bgClass: 'bg-rose-50 text-rose-700 border-rose-200',
    textClass: 'text-rose-600',
    label: 'Failed',
  },
  timeout: {
    dotClass: 'bg-orange-500',
    bgClass: 'bg-orange-50 text-orange-700 border-orange-200',
    textClass: 'text-orange-600',
    label: 'Timeout',
  },
  pending: {
    dotClass: 'bg-slate-400',
    bgClass: 'bg-slate-50 text-slate-600 border-slate-200',
    textClass: 'text-slate-500',
    label: 'Pending',
  },
  waiting: {
    dotClass: 'bg-amber-500',
    bgClass: 'bg-amber-50 text-amber-700 border-amber-200',
    textClass: 'text-amber-600',
    label: 'Waiting',
  },
  cancelled: {
    dotClass: 'bg-slate-400',
    bgClass: 'bg-slate-50 text-slate-600 border-slate-200',
    textClass: 'text-slate-500',
    label: 'Cancelled',
  },
}

// ---- Helpers ----

function formatDuration(ms: number | null): string {
  if (ms === null) return '—'
  if (ms < 1000) return `${ms}ms`
  const seconds = ms / 1000
  if (seconds < 60) return `${seconds.toFixed(1)}s`
  const minutes = seconds / 60
  return `${minutes.toFixed(1)}m`
}

function StatusDot({ status }: { status: ExecutionStatus }) {
  const { t } = useI18n()
  const cfg = STATUS_CONFIG[status]
  return (
    <span className="flex items-center gap-2">
      <span
        className={`inline-block h-2.5 w-2.5 rounded-full ${cfg.dotClass} ${status === 'running' ? 'animate-pulse' : ''}`}
      />
      <span className={cfg.textClass}>{t(`execution.status.${status}`, undefined, cfg.label)}</span>
    </span>
  )
}

// ---- Status Filter Options ----

const STATUS_FILTER_VALUES = ['all', 'pending', 'running', 'completed', 'failed', 'timeout', 'cancelled'] as const

// ---- Row animation variant ----

const rowVariants = {
  hidden: { opacity: 0, y: 12 },
  visible: (i: number) => ({
    opacity: 1,
    y: 0,
    transition: { delay: i * 0.04, duration: 0.3, ease: 'easeOut' as const },
  }),
}

const cardVariants = {
  hidden: { opacity: 0, y: 16 },
  visible: (i: number) => ({
    opacity: 1,
    y: 0,
    transition: { delay: i * 0.05, duration: 0.35, ease: 'easeOut' as const },
  }),
}

// ---- Component ----

export default function ExecutionHistoryPage() {
  const { t, formatRelative } = useI18n()
  const {
    goBack,
    selectedWorkflowId,
    workflows,
    executions,
    navigate,
  } = useAppStore()

  const [statusFilter, setStatusFilter] = useState<string>('all')

  const workflow = workflows.find((w) => w.id === selectedWorkflowId)

  const filteredExecutions = useMemo(() => {
    let filtered = selectedWorkflowId
      ? executions.filter((e) => e.workflowId === selectedWorkflowId)
      : executions
    if (statusFilter !== 'all') {
      filtered = filtered.filter((e) => e.status === statusFilter)
    }
    return filtered
  }, [executions, selectedWorkflowId, statusFilter])

  const handleViewDetail = (executionId: string) => {
    navigate('execution-detail', { id: executionId })
  }

  const formatDateRange = () => {
    if (filteredExecutions.length === 0) return t('executions.noData')
    const sorted = [...filteredExecutions].sort(
      (a, b) =>
        new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    )
    const newest = new Date(sorted[0].createdAt)
    const oldest = new Date(sorted[sorted.length - 1].createdAt)
    return `${formatRelative(oldest)} — ${formatRelative(newest)}`
  }

  return (
    <div className="min-h-screen bg-slate-50">
      {/* Header */}
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/80 backdrop-blur-sm">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-3 sm:px-6">
          <Button
            variant="ghost"
            size="icon"
            onClick={goBack}
            className="shrink-0"
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div className="flex min-w-0 items-center gap-2">
            <h1 className="truncate text-lg font-semibold text-slate-900">
              {t('executions.title')}
            </h1>
            {workflow && (
              <Badge
                variant="outline"
                className="shrink-0 border-emerald-200 bg-emerald-50 text-emerald-700"
              >
                {workflow.name}
              </Badge>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
        <QueueOperationsPanel />
        {/* Filter Bar */}
        <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2">
            <Filter className="h-4 w-4 text-slate-400" />
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-[170px]">
                <SelectValue placeholder={t('executions.filterStatus')} />
              </SelectTrigger>
              <SelectContent>
                {STATUS_FILTER_VALUES.map((value) => (
                  <SelectItem key={value} value={value}>
                    {value === 'all' ? t('executions.allStatuses') : t(`execution.status.${value}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <span className="text-sm text-slate-500">
            {t(filteredExecutions.length === 1 ? 'executions.countOne' : 'executions.countOther', { count: filteredExecutions.length })}
            {filteredExecutions.length > 0 && (
              <span className="ml-1 text-slate-400">
                · {formatDateRange()}
              </span>
            )}
          </span>
        </div>

        {/* Empty State */}
        {filteredExecutions.length === 0 && (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4 }}
            className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white py-20"
          >
            <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-full bg-slate-100">
              <Inbox className="h-8 w-8 text-slate-400" />
            </div>
            <p className="text-sm font-medium text-slate-600">
              {t('executions.none')}
            </p>
            <p className="mt-1 text-sm text-slate-400">
              {statusFilter !== 'all'
                ? t('executions.tryFilter')
                : t('executions.runToSee')}
            </p>
          </motion.div>
        )}

        {/* Desktop Table */}
        {filteredExecutions.length > 0 && (
          <>
            {/* Desktop */}
            <Card className="hidden overflow-hidden sm:block">
              <Table>
                <TableHeader>
                  <TableRow className="bg-slate-50/80 hover:bg-slate-50/80">
                    <TableHead className="w-[140px]">{t('executions.col.status')}</TableHead>
                    <TableHead>{t('executions.col.triggeredBy')}</TableHead>
                    <TableHead>{t('executions.col.started')}</TableHead>
                    <TableHead className="w-[100px]">{t('executions.col.duration')}</TableHead>
                    <TableHead className="w-[80px] text-right">
                      {t('executions.col.actions')}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  <AnimatePresence mode="popLayout">
                    {filteredExecutions.map((exec, i) => {
                      return (
                        <motion.tr
                          key={exec.id}
                          custom={i}
                          variants={rowVariants}
                          initial="hidden"
                          animate="visible"
                          exit="hidden"
                          layout
                          className={
                            'cursor-pointer border-b border-slate-100 transition-colors last:border-b-0 hover:bg-slate-50'
                          }
                          onClick={() => handleViewDetail(exec.id)}
                        >
                          <TableCell>
                            <StatusDot status={exec.status} />
                          </TableCell>
                          <TableCell className="font-medium capitalize text-slate-700">
                            {exec.triggeredBy}
                          </TableCell>
                          <TableCell className="text-slate-500">
                            {exec.startedAt
                              ? formatRelative(exec.startedAt)
                              : '—'}
                          </TableCell>
                          <TableCell className="font-mono text-sm text-slate-600">
                            {formatDuration(exec.durationMs)}
                          </TableCell>
                          <TableCell className="text-right">
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50"
                              onClick={(e) => {
                                e.stopPropagation()
                                handleViewDetail(exec.id)
                              }}
                            >
                              <Eye className="mr-1 h-3.5 w-3.5" />
                              {t('executions.view')}
                            </Button>
                          </TableCell>
                        </motion.tr>
                      )
                    })}
                  </AnimatePresence>
                </TableBody>
              </Table>
            </Card>

            {/* Mobile Cards */}
            <div className="flex flex-col gap-3 sm:hidden">
              <AnimatePresence mode="popLayout">
                {filteredExecutions.map((exec, i) => {
                  const cfg = STATUS_CONFIG[exec.status]
                  return (
                    <motion.div
                      key={exec.id}
                      custom={i}
                      variants={cardVariants}
                      initial="hidden"
                      animate="visible"
                      exit="hidden"
                      layout
                    >
                      <Card
                        className="cursor-pointer p-4 transition-shadow hover:shadow-md"
                        onClick={() => handleViewDetail(exec.id)}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-center gap-2.5">
                            <span
                              className={`inline-block h-2.5 w-2.5 shrink-0 rounded-full ${cfg.dotClass} ${exec.status === 'running' ? 'animate-pulse' : ''}`}
                            />
                            <Badge
                              variant="outline"
                              className={`text-xs ${cfg.bgClass}`}
                            >
                              {t(`execution.status.${exec.status}`, undefined, cfg.label)}
                            </Badge>
                          </div>
                          <span className="shrink-0 font-mono text-xs text-slate-500">
                            {formatDuration(exec.durationMs)}
                          </span>
                        </div>
                        <div className="mt-3 flex items-center justify-between">
                          <span className="text-sm capitalize text-slate-600">
                            <span className="text-slate-400">{t('executions.triggeredBy')}</span>{' '}
                            <span className="font-medium text-slate-700">
                              {exec.triggeredBy}
                            </span>
                          </span>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="h-8 text-xs text-emerald-600 hover:text-emerald-700 hover:bg-emerald-50"
                            onClick={(e) => {
                              e.stopPropagation()
                              handleViewDetail(exec.id)
                            }}
                          >
                            <Eye className="mr-1 h-3 w-3" />
                            {t('executions.view')}
                          </Button>
                        </div>
                        <p className="mt-2 text-xs text-slate-400">
                          {exec.startedAt
                            ? formatRelative(exec.startedAt)
                            : '—'}
                        </p>
                      </Card>
                    </motion.div>
                  )
                })}
              </AnimatePresence>
            </div>
          </>
        )}
      </main>
    </div>
  )
}