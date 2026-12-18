'use client'

import { motion } from 'framer-motion'
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts'
import {
  Workflow,
  Play,
  CheckCircle,
  AlertTriangle,
  Plus,
  Puzzle,
  Upload,
  Clock,
  ArrowUpRight,
  Activity,
} from 'lucide-react'

import { useAppStore } from '@/lib/store'
import type { ExecutionStatus } from '@/lib/types'

import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { toast } from 'sonner'
import { useI18n } from '@/lib/i18n/provider'
import { ImportN8nDialog } from './import-n8n-dialog'
import { useState } from 'react'

// ===== Animation Variants =====
const containerVariants = {
  hidden: { opacity: 0 },
  visible: {
    opacity: 1,
    transition: { staggerChildren: 0.1, delayChildren: 0.05 },
  },
}

const itemVariants = {
  hidden: { opacity: 0, y: 16 },
  visible: {
    opacity: 1,
    y: 0,
    transition: { duration: 0.4, ease: [0.25, 0.46, 0.45, 0.94] as const },
  },
}

// ===== Status Color Helpers =====
const executionStatusStyle: Record<
  ExecutionStatus,
  { label: string; className: string; pulse?: boolean }
> = {
  completed: {
    label: 'Completed',
    className:
      'bg-emerald-100 text-emerald-700 border-emerald-200 dark:bg-emerald-950 dark:text-emerald-300 dark:border-emerald-800',
  },
  running: {
    label: 'Running',
    className:
      'bg-teal-100 text-teal-700 border-teal-200 dark:bg-teal-950 dark:text-teal-300 dark:border-teal-800',
    pulse: true,
  },
  failed: {
    label: 'Failed',
    className:
      'bg-rose-100 text-rose-700 border-rose-200 dark:bg-rose-950 dark:text-rose-300 dark:border-rose-800',
  },
  timeout: {
    label: 'Timeout',
    className:
      'bg-orange-100 text-orange-700 border-orange-200 dark:bg-orange-950 dark:text-orange-300 dark:border-orange-800',
  },
  pending: {
    label: 'Pending',
    className:
      'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700',
  },
  waiting: {
    label: 'Waiting',
    className:
      'bg-amber-100 text-amber-700 border-amber-200 dark:bg-amber-950 dark:text-amber-300 dark:border-amber-800',
  },
  cancelled: {
    label: 'Cancelled',
    className:
      'bg-slate-100 text-slate-500 border-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700',
  },
}

function formatDuration(ms: number | null): string {
  if (ms === null) return '—'
  if (ms < 1000) return `${ms}ms`
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`
  const min = Math.floor(ms / 60000)
  const sec = Math.round((ms % 60000) / 1000)
  return `${min}m ${sec}s`
}

// ===== Stats Card Component =====
function StatCard({
  icon: Icon,
  value,
  label,
  iconBg,
  iconColor,
  index,
}: {
  icon: React.ElementType
  value: string | number
  label: string
  iconBg: string
  iconColor: string
  index: number
}) {
  return (
    <motion.div variants={itemVariants} custom={index}>
      <Card className="rounded-xl shadow-sm hover:shadow-md transition-shadow duration-200">
        <CardContent className="p-5 flex items-center gap-4">
          <div
            className={`flex items-center justify-center w-11 h-11 rounded-full shrink-0 ${iconBg}`}
          >
            <Icon className={`w-5 h-5 ${iconColor}`} />
          </div>
          <div className="min-w-0">
            <p className="text-2xl font-bold text-slate-900 leading-tight">
              {value}
            </p>
            <p className="text-sm text-slate-500 mt-0.5 truncate">{label}</p>
          </div>
        </CardContent>
      </Card>
    </motion.div>
  )
}

// ===== Main Dashboard =====
export default function DashboardPage() {
  const { t, formatNumber, formatRelative } = useI18n()
  const {
    stats,
    workflows,
    projects,
    executions,
    credentials,
    navigate,
    selectWorkflow,
    selectExecution,
    createWorkflow,
  } = useAppStore()
  const selectedProjectId = useAppStore(s => s.selectedProjectId)

  const recentWorkflows = workflows.slice(0, 5)
  const recentExecutions = executions.slice(0, 5)

  const getProjectName = (projectId: string) =>
    projects.find((p) => p.id === projectId)?.name ?? t('dashboard.unknown')

  const handleWorkflowClick = (id: string) => {
    selectWorkflow(id)
    navigate('canvas')
  }

  const handleExecutionClick = (id: string) => {
    selectExecution(id)
    navigate('execution-detail', { id })
  }

  const [importOpen, setImportOpen] = useState(false)
  const handleNewWorkflow = async () => {
    const projectId = selectedProjectId || projects[0]?.id
    if (!projectId) {
      toast.error(t('dashboard.needProject'))
      navigate('project')
      return
    }
    const name = window.prompt('Name your workflow', 'Untitled workflow')?.trim()
    if (!name) return
    const created = await createWorkflow(projectId, name)
    if (!created) {
      toast.error(t('dashboard.createFailed'))
      return
    }
    // createWorkflow persists the record and selects it before opening the
    // canvas; do not create an unsaved draft with no workflow ID.
    navigate('canvas')
  }

  const onboardingSteps = [
    { label: t('dashboard.step.project'), done: projects.length > 0, action: () => navigate('project'), actionLabel: t('dashboard.step.projectAction') },
    { label: t('dashboard.step.workflow'), done: workflows.length > 0, action: handleNewWorkflow, actionLabel: t('dashboard.step.workflowAction') },
    { label: t('dashboard.step.run'), done: executions.some((execution) => execution.status === 'completed'), action: () => { if (workflows[0]) selectWorkflow(workflows[0].id); navigate(workflows.length ? 'canvas' : 'automation-hub') }, actionLabel: t('dashboard.step.runAction') },
    // Connecting an outside account comes after the first win: a manual trigger and a small step run without one.
    { label: t('dashboard.step.connect'), done: credentials.some((credential) => credential.isValid), action: () => navigate('integrations'), actionLabel: t('dashboard.step.connectAction') },
  ]
  const onboardingComplete = onboardingSteps.every((step) => step.done)

  return (
    <div className="mx-auto w-full max-w-[1440px] min-w-0 space-y-6">
      {/* Page introduction: the shared application header already carries the page title. */}
      <motion.div
        initial={{ opacity: 0, y: -8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4 }}
        className="flex flex-wrap items-end justify-between gap-3"
      >
        <div>
          <p className="text-sm font-medium text-emerald-700">{t('dashboard.overview')}</p>
          <p className="mt-1 text-sm text-slate-500">
            {t('dashboard.welcome')}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setImportOpen(true)}>
            Import from n8n
          </Button>
          <Button onClick={handleNewWorkflow} className="bg-emerald-600 text-white hover:bg-emerald-700">
            <Plus className="mr-2 h-4 w-4" /> {t('dashboard.newWorkflow')}
          </Button>
        </div>
        <ImportN8nDialog
          open={importOpen}
          projectId={selectedProjectId || projects[0]?.id || null}
          onClose={() => setImportOpen(false)}
          onSaved={(workflowId) => { setImportOpen(false); selectWorkflow(workflowId); navigate('canvas') }}
        />
      </motion.div>

        {/* Guided onboarding: progress is derived from existing project/workflow/execution data. */}
        {!onboardingComplete && (
          <Card className="rounded-xl border-emerald-100 bg-white shadow-sm">
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <CardTitle className="text-base">{t('dashboard.onboarding.title')}</CardTitle>
                  <p className="mt-1 text-sm text-slate-500">{t('dashboard.onboarding.subtitle')}</p>
                </div>
                <Badge variant="outline">{t('dashboard.onboarding.progress', { done: onboardingSteps.filter((step) => step.done).length, total: onboardingSteps.length })}</Badge>
              </div>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100">
                <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${(onboardingSteps.filter((step) => step.done).length / onboardingSteps.length) * 100}%` }} />
              </div>
            </CardHeader>
            <CardContent className="grid gap-3 sm:grid-cols-2">
              {onboardingSteps.map((step, index) => (
                <div key={step.label} className="flex items-center gap-3 rounded-lg border border-slate-100 p-3">
                  {step.done ? <CheckCircle className="h-5 w-5 shrink-0 text-emerald-600" /> : <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-slate-300 text-xs text-slate-500">{index + 1}</span>}
                  <span className={`min-w-0 flex-1 text-sm ${step.done ? 'text-slate-500 line-through' : 'font-medium text-slate-800'}`}>{step.label}</span>
                  {!step.done && <Button size="sm" variant="outline" onClick={step.action}>{step.actionLabel}</Button>}
                </div>
              ))}
            </CardContent>
          </Card>
        )}

        {/* SECTION 1 — Stats Cards */}
        <motion.div
          className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4"
          variants={containerVariants}
          initial="hidden"
          animate="visible"
        >
          <StatCard
            icon={Workflow}
            value={stats.totalWorkflows}
            label={t('dashboard.stat.workflows')}
            iconBg="bg-emerald-100"
            iconColor="text-emerald-600"
            index={0}
          />
          <StatCard
            icon={Play}
            value={formatNumber(stats.totalExecutions)}
            label={t('dashboard.stat.executions')}
            iconBg="bg-teal-100"
            iconColor="text-teal-600"
            index={1}
          />
          <StatCard
            icon={CheckCircle}
            value={`${stats.successRate}%`}
            label={t('dashboard.stat.successRate')}
            iconBg="bg-green-100"
            iconColor="text-green-600"
            index={2}
          />
          <StatCard
            icon={AlertTriangle}
            value={stats.failuresToday}
            label={t('dashboard.stat.failuresToday')}
            iconBg="bg-rose-100"
            iconColor="text-rose-600"
            index={3}
          />
        </motion.div>

        <motion.div variants={itemVariants} initial="hidden" animate="visible">
          <Card className="rounded-xl shadow-sm border-emerald-100 bg-gradient-to-r from-emerald-50/70 to-white">
            <CardContent className="p-5 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
              <div>
                <div className="flex items-center gap-2"><Puzzle className="size-5 text-emerald-600" /><span className="font-semibold text-slate-900">{t('dashboard.platform.title')}</span></div>
                <p className="text-sm text-slate-600 mt-1">{t('dashboard.platform.body')}</p>
              </div>
              <div className="flex gap-2">
                <Button variant="outline" onClick={() => navigate('automation-hub')}>{t('dashboard.platform.open')} <ArrowUpRight className="ml-2 size-4" /></Button>
                <Button variant="outline" onClick={() => navigate('conversations')}>{t('dashboard.conversations')} <ArrowUpRight className="ml-2 size-4" /></Button>
              </div>
            </CardContent>
          </Card>
        </motion.div>

        {/* Main 2-Column Grid */}
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-12">
          {/* LEFT COLUMN — Workflows + Chart */}
          <div className="space-y-5 xl:col-span-7">
            {/* SECTION 2 — Recent Workflows Table */}
            <motion.div
              variants={itemVariants}
              initial="hidden"
              animate="visible"
              transition={{ delay: 0.3 }}
            >
              <Card className="rounded-xl shadow-sm">
                <CardHeader>
                  <CardTitle className="text-slate-900 text-lg">
                    {t('dashboard.recentWorkflows')}
                  </CardTitle>
                </CardHeader>
                <CardContent className="p-0">
                  <div className="max-h-96 overflow-y-auto">
                    <Table>
                      <TableHeader>
                        <TableRow className="hover:bg-transparent">
                          <TableHead className="pl-6">{t('dashboard.col.name')}</TableHead>
                          <TableHead className="hidden md:table-cell">
                            {t('dashboard.col.project')}
                          </TableHead>
                          <TableHead className="hidden sm:table-cell">
                            {t('dashboard.col.version')}
                          </TableHead>
                          <TableHead className="hidden md:table-cell">
                            {t('dashboard.col.updated')}
                          </TableHead>
                          <TableHead className="pr-6 text-right">
                            {t('dashboard.col.status')}
                          </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {recentWorkflows.map((wf) => (
                          <TableRow
                            key={wf.id}
                            className="cursor-pointer hover:bg-slate-50 transition-colors"
                            onClick={() => handleWorkflowClick(wf.id)}
                          >
                            <TableCell className="pl-6 font-medium text-slate-900">
                              <div className="flex items-center gap-2">
                                {wf.name}
                                <Badge
                                  variant="outline"
                                  className={`text-[10px] px-1.5 py-0 ${
                                    wf.isActive
                                      ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950 dark:text-emerald-300 dark:border-emerald-800'
                                      : 'bg-slate-50 text-slate-500 border-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700'
                                  }`}
                                >
                                  {wf.isActive ? t('billing.active') : t('dashboard.inactive')}
                                </Badge>
                              </div>
                            </TableCell>
                            <TableCell className="hidden md:table-cell text-slate-600">
                              {getProjectName(wf.projectId)}
                            </TableCell>
                            <TableCell className="hidden sm:table-cell text-slate-600">
                              v{wf.version}
                            </TableCell>
                            <TableCell className="hidden md:table-cell text-slate-500">
                              {formatRelative(wf.updatedAt)}
                            </TableCell>
                            <TableCell className="pr-6 text-right">
                              <Badge
                                variant="outline"
                                className={`text-[10px] px-1.5 py-0 ${
                                  wf.isValid
                                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950 dark:text-emerald-300 dark:border-emerald-800'
                                    : 'bg-rose-50 text-rose-600 border-rose-200 dark:bg-rose-950 dark:text-rose-300 dark:border-rose-800'
                                }`}
                              >
                                {wf.isValid ? t('dashboard.valid') : t('dashboard.invalid')}
                              </Badge>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </CardContent>
              </Card>
            </motion.div>

            {/* Executions Over Time Chart */}
            <motion.div
              variants={itemVariants}
              initial="hidden"
              animate="visible"
              transition={{ delay: 0.45 }}
            >
              <Card className="rounded-xl shadow-sm">
                <CardHeader>
                  <CardTitle className="text-slate-900 text-lg">
                    {t('dashboard.executionsOverTime')}
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="h-56">
                    <ResponsiveContainer width="100%" height="100%">
                      <AreaChart
                        data={stats.executionVolume}
                        margin={{ top: 4, right: 4, left: -12, bottom: 0 }}
                      >
                        <defs>
                          <linearGradient
                            id="execGradient"
                            x1="0"
                            y1="0"
                            x2="0"
                            y2="1"
                          >
                            <stop
                              offset="0%"
                              stopColor="#10b981"
                              stopOpacity={0.2}
                            />
                            <stop
                              offset="100%"
                              stopColor="#10b981"
                              stopOpacity={0.02}
                            />
                          </linearGradient>
                        </defs>
                        <CartesianGrid
                          strokeDasharray="3 3"
                          stroke="#e2e8f0"
                          vertical={false}
                        />
                        <XAxis
                          dataKey="day"
                          axisLine={false}
                          tickLine={false}
                          tick={{ fontSize: 12, fill: '#94a3b8' }}
                        />
                        <YAxis
                          axisLine={false}
                          tickLine={false}
                          tick={{ fontSize: 12, fill: '#94a3b8' }}
                        />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: '#fff',
                            border: '1px solid #e2e8f0',
                            borderRadius: '8px',
                            boxShadow: '0 4px 12px rgba(0,0,0,0.08)',
                            fontSize: '13px',
                          }}
                          labelStyle={{
                            fontWeight: 600,
                            color: '#0f172a',
                            marginBottom: '4px',
                          }}
                        />
                        <Area
                          type="monotone"
                          dataKey="executions"
                          stroke="#10b981"
                          strokeWidth={2}
                          fill="url(#execGradient)"
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                </CardContent>
              </Card>
            </motion.div>
          </div>

          {/* RIGHT COLUMN — Activity + Quick Actions */}
          <div className="space-y-5 xl:col-span-5">
            {/* SECTION 3 — Recent Activity */}
            <motion.div
              variants={itemVariants}
              initial="hidden"
              animate="visible"
              transition={{ delay: 0.35 }}
            >
              <Card className="rounded-xl shadow-sm">
                <CardHeader>
                  <CardTitle className="text-slate-900 text-lg">
                    {t('dashboard.recentActivity')}
                  </CardTitle>
                </CardHeader>
                <CardContent className="p-0">
                  <div className="max-h-96 overflow-y-auto">
                    <div className="divide-y divide-slate-100">
                      {recentExecutions.map((exec) => {
                        const statusInfo = executionStatusStyle[exec.status]
                        return (
                          <button
                            key={exec.id}
                            className="w-full text-left px-6 py-3.5 hover:bg-slate-50 transition-colors flex items-center gap-3 group"
                            onClick={() => handleExecutionClick(exec.id)}
                          >
                            <div className="flex-1 min-w-0">
                              <p className="text-sm font-medium text-slate-800 truncate">
                                {exec.workflow?.name ?? t('dashboard.unknownWorkflow')}
                              </p>
                              <div className="flex items-center gap-2 mt-1">
                                <Clock className="w-3 h-3 text-slate-400 shrink-0" />
                                <span className="text-xs text-slate-500">
                                  {formatDuration(exec.durationMs)}
                                </span>
                                <span className="text-xs text-slate-300">·</span>
                                <span className="text-xs text-slate-500">
                                  {formatRelative(exec.createdAt)}
                                </span>
                              </div>
                            </div>
                            <Badge
                              variant="outline"
                              className={`text-[10px] px-1.5 py-0 shrink-0 ${statusInfo.className} ${statusInfo.pulse ? 'animate-pulse' : ''}`}
                            >
                              {t(`execution.status.${exec.status}`, undefined, statusInfo.label)}
                            </Badge>
                            <ArrowUpRight className="w-3.5 h-3.5 text-slate-300 group-hover:text-slate-500 transition-colors shrink-0" />
                          </button>
                        )
                      })}
                    </div>
                  </div>
                </CardContent>
              </Card>
            </motion.div>

            {/* SECTION 4 — Quick Actions */}
            <motion.div
              variants={itemVariants}
              initial="hidden"
              animate="visible"
              transition={{ delay: 0.5 }}
            >
              <Card className="rounded-xl shadow-sm">
                <CardHeader>
                  <CardTitle className="text-slate-900 text-lg">
                    {t('dashboard.quickActions')}
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  <Button
                    className="w-full justify-start gap-3 h-11 bg-emerald-600 hover:bg-emerald-700 text-white"
                    onClick={handleNewWorkflow}
                  >
                    <Plus className="w-4 h-4" />
                    {t('dashboard.newWorkflow')}
                  </Button>
                  <Button
                    variant="outline"
                    className="w-full justify-start gap-3 h-11 border-slate-200 text-slate-700 hover:bg-slate-50 hover:text-slate-900"
                    onClick={() => navigate('integrations')}
                  >
                    <Puzzle className="w-4 h-4" />
                    {t('dashboard.browseIntegrations')}
                  </Button>
                  <Button
                    variant="outline"
                    className="w-full justify-start gap-3 h-11 border-slate-200 text-slate-700 hover:bg-slate-50 hover:text-slate-900"
                    onClick={() => navigate('ai-operations')}
                  >
                    <Activity className="w-4 h-4" />
                    {t('dashboard.aiOperations')}
                  </Button>
                  <Button
                    variant="outline"
                    className="w-full justify-start gap-3 h-11 border-slate-200 text-slate-700 hover:bg-slate-50 hover:text-slate-900"
                    onClick={() => navigate('knowledge-base')}
                  >
                    <Upload className="w-4 h-4" />
                    {t('dashboard.uploadDocument')}
                  </Button>
                </CardContent>
              </Card>
            </motion.div>
          </div>
        </div>
    </div>
  )
}
