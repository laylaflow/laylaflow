'use client'

import { useState, useMemo } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import {
  MessageSquare,
  Users,
  Database,
  Brain,
  HardDrive,
  Megaphone,
  BarChart3,
  Wrench,
  Code,
  Phone,
  ShoppingCart,
  Calculator,
  Briefcase,
  Share2,
  Target,
  Search,
  X,
  Zap,
  ArrowRight,
  type LucideIcon,
} from 'lucide-react'
import { useAppStore } from '@/lib/store'
import { Integration, IntegrationCategory } from '@/lib/types'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'

// ===== Category Config =====

const CATEGORY_ICON_MAP: Record<IntegrationCategory, LucideIcon> = {
  messaging: MessageSquare,
  crm: Users,
  database: Database,
  ai: Brain,
  storage: HardDrive,
  marketing: Megaphone,
  analytics: BarChart3,
  utility: Wrench,
  developer: Code,
  communication: Phone,
  ecommerce: ShoppingCart,
  accounting: Calculator,
  productivity: Briefcase,
  social: Share2,
  lead_generation: Target,
}

const CATEGORY_COLORS: Record<IntegrationCategory, string> = {
  messaging: 'bg-purple-100 text-purple-700 dark:bg-purple-950 dark:text-purple-300',
  crm: 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300',
  database: 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300',
  ai: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300',
  storage: 'bg-orange-100 text-orange-700 dark:bg-orange-950 dark:text-orange-300',
  marketing: 'bg-pink-100 text-pink-700 dark:bg-pink-950 dark:text-pink-300',
  analytics: 'bg-cyan-100 text-cyan-700 dark:bg-cyan-950 dark:text-cyan-300',
  utility: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  developer: 'bg-teal-100 text-teal-700 dark:bg-teal-950 dark:text-teal-300',
  communication: 'bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300',
  ecommerce: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300',
  accounting: 'bg-indigo-100 text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300',
  productivity: 'bg-orange-100 text-orange-700 dark:bg-orange-950 dark:text-orange-300',
  social: 'bg-blue-100 text-blue-700 dark:bg-blue-950 dark:text-blue-300',
  lead_generation: 'bg-violet-100 text-violet-700 dark:bg-violet-950 dark:text-violet-300',
}

const ICON_BG_COLORS: Record<IntegrationCategory, string> = {
  messaging: 'bg-purple-500',
  crm: 'bg-rose-500',
  database: 'bg-amber-500',
  ai: 'bg-emerald-500',
  storage: 'bg-orange-500',
  marketing: 'bg-pink-500',
  analytics: 'bg-cyan-500',
  utility: 'bg-slate-500',
  developer: 'bg-teal-500',
  communication: 'bg-sky-500',
  ecommerce: 'bg-emerald-600',
  accounting: 'bg-indigo-500',
  productivity: 'bg-orange-500',
  social: 'bg-blue-500',
  lead_generation: 'bg-violet-500',
}

const ALL_CATEGORIES: { value: IntegrationCategory | 'all'; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'messaging', label: 'Messaging' },
  { value: 'crm', label: 'CRM' },
  { value: 'database', label: 'Database' },
  { value: 'ai', label: 'AI' },
  { value: 'storage', label: 'Storage' },
  { value: 'marketing', label: 'Marketing' },
  { value: 'analytics', label: 'Analytics' },
  { value: 'utility', label: 'Utility' },
  { value: 'developer', label: 'Developer' },
  { value: 'communication', label: 'Communication' },
  { value: 'ecommerce', label: 'E-Commerce' },
  { value: 'accounting', label: 'Accounting' },
  { value: 'productivity', label: 'Productivity' },
  { value: 'social', label: 'Social media' },
  { value: 'lead_generation', label: 'Lead generation' },
]

// ===== Detail Dialog =====

function IntegrationDetailDialog({
  integration,
  open,
  onOpenChange,
}: {
  integration: Integration | null
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const navigate = useAppStore((s) => s.navigate)
  if (!integration) return null
  const Icon = CATEGORY_ICON_MAP[integration.category]
  const iconBg = ICON_BG_COLORS[integration.category]

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <div className="flex items-center gap-3">
            <div className={`flex items-center justify-center w-11 h-11 rounded-lg ${iconBg} text-white font-bold text-lg shrink-0`}>
              {integration.name[0]}
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <DialogTitle className="truncate">
                  {integration.name}
                </DialogTitle>
                {integration.isPremium && (
                  <Badge className="bg-amber-100 text-amber-700 border-amber-200 dark:bg-amber-950 dark:text-amber-300 dark:border-amber-800 shrink-0">
                    Pro
                  </Badge>
                )}
                {integration.liveVerified ? (
                  <Badge className="bg-emerald-100 text-emerald-700 border-emerald-200 dark:bg-emerald-950 dark:text-emerald-300 dark:border-emerald-800 shrink-0">
                    Tested live
                  </Badge>
                ) : (
                  <Badge variant="outline" className="shrink-0 text-muted-foreground" title="Built from the provider's documentation and tested with recorded responses. Not yet run against the real service.">
                    Not tested live
                  </Badge>
                )}
              </div>
              <DialogDescription className="mt-1">
                {integration.description}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="space-y-4 mt-2">
          <Button
            className="w-full bg-emerald-600 hover:bg-emerald-700 text-white"
            onClick={() => { onOpenChange(false); navigate('credentials', { connect: integration.key }) }}
          >
            {integration.oauthManaged ? (integration.oauthConfigured === false ? 'Connect (sign-in not set up yet)' : 'Connect with OAuth') : 'Connect'}
          </Button>

          {/* Category */}
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground">Category:</span>
            <Badge variant="secondary" className={CATEGORY_COLORS[integration.category]}>
              <Icon className="size-3 mr-1" />
              {integration.category.charAt(0).toUpperCase() + integration.category.slice(1)}
            </Badge>
          </div>

          {/* Operations */}
          {integration.operations.length > 0 && (
            <div>
              <h4 className="text-sm font-semibold mb-2 flex items-center gap-2">
                <Zap className="size-4 text-emerald-500" />
                Operations ({integration.operations.filter((operation) => operation.runtimeAvailable !== false).length} ready / {integration.operations.length} listed)
              </h4>
              <div className="space-y-2">
                {integration.operations.map((op) => (
                  <div
                    key={op.key}
                    className="rounded-md border bg-slate-50/50 dark:bg-slate-900/50 p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-sm font-medium">{op.name}</p>
                      {op.runtimeAvailable === false ? (
                        <Badge variant="destructive">Not executable yet</Badge>
                      ) : (
                        <Badge variant="secondary">Executable</Badge>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {op.description}
                    </p>
                    <div className="flex flex-wrap gap-3 mt-2 text-xs text-muted-foreground">
                      <span>
                        <strong className="text-foreground/70">In:</strong>{' '}
                        {(Array.isArray(op.inputs) ? op.inputs.map((field) => field.name) : Object.keys(op.inputs)).join(', ')}
                      </span>
                      <span>
                        <strong className="text-foreground/70">Out:</strong>{' '}
                        {Object.keys(op.outputs).join(', ')}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Triggers */}
          {integration.triggers.length > 0 && (
            <div>
              <h4 className="text-sm font-semibold mb-2 flex items-center gap-2">
                <ArrowRight className="size-4 text-teal-500" />
                Triggers ({integration.triggers.length})
              </h4>
              <div className="space-y-2">
                {integration.triggers.map((trigger) => (
                  <div
                    key={trigger.key}
                    className="rounded-md border bg-slate-50/50 dark:bg-slate-900/50 p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-sm font-medium">{trigger.name}</p>
                      <Badge variant="outline">Descriptive only</Badge>
                    </div>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      {trigger.description}
                    </p>
                    <div className="mt-2 text-xs text-muted-foreground">
                      <strong className="text-foreground/70">Outputs:</strong>{' '}
                      {Object.keys(trigger.outputs).join(', ')}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {integration.operations.length === 0 && integration.triggers.length === 0 && (
            <p className="text-sm text-muted-foreground text-center py-4">
              No operations or triggers defined yet.
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

// ===== Main Component =====

export default function IntegrationsPage() {
  const { integrations } = useAppStore()
  const navigate = useAppStore((s) => s.navigate)
  const [search, setSearch] = useState('')
  const [activeCategory, setActiveCategory] = useState<IntegrationCategory | 'all'>('all')
  const [detailIntegration, setDetailIntegration] = useState<Integration | null>(null)
  const [detailOpen, setDetailOpen] = useState(false)

  const filtered = useMemo(() => {
    let result = integrations
    if (activeCategory !== 'all') {
      result = result.filter((i) => i.category === activeCategory)
    }
    if (search.trim()) {
      const q = search.toLowerCase()
      result = result.filter(
        (i) =>
          i.name.toLowerCase().includes(q) ||
          i.description.toLowerCase().includes(q)
      )
    }
    return result
  }, [integrations, activeCategory, search])

  const handleCardClick = (integration: Integration) => {
    setDetailIntegration(integration)
    setDetailOpen(true)
  }


  return (
    <div className="space-y-6">
      {/* Header */}
      <div>
        <h1 className="text-2xl font-bold tracking-tight">Integration Marketplace</h1>
        <p className="text-muted-foreground mt-1">
          Discover and install integrations to extend your workflows.
        </p>
      </div>

      {integrations.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200" data-testid="live-verification-notice">
          <strong>{integrations.filter(item => item.liveVerified).length} of {integrations.length} apps have been tested against the real service.</strong>{' '}
          The rest are built from each provider&apos;s documentation and tested with recorded responses. Test a connection and a single step in a copy of your workflow before you rely on an app in production.
        </div>
      )}

      {/* Search + Category Filters */}
      <div className="space-y-4">
        <div className="relative max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
          <Input
            placeholder="Search integrations..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9"
          />
          {search && (
            <button
              onClick={() => setSearch('')}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              <X className="size-4" />
            </button>
          )}
        </div>

        <div className="flex flex-wrap gap-2">
          {ALL_CATEGORIES.map((cat) => {
            const isActive = activeCategory === cat.value
            return (
              <Button
                key={cat.value}
                variant={isActive ? 'default' : 'outline'}
                size="sm"
                className={
                  isActive
                    ? 'bg-emerald-600 hover:bg-emerald-700 text-white'
                    : ''
                }
                onClick={() => setActiveCategory(cat.value)}
              >
                {cat.label}
              </Button>
            )
          })}
        </div>
      </div>

      {/* Grid */}
      {filtered.length === 0 ? (
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          className="flex flex-col items-center justify-center py-16 text-center"
        >
          <div className="rounded-full bg-slate-100 dark:bg-slate-800 p-4 mb-4">
            <Search className="size-8 text-muted-foreground" />
          </div>
          <h3 className="text-lg font-semibold">No integrations found</h3>
          <p className="text-muted-foreground mt-1 max-w-sm">
            Try adjusting your search or filter to find what you&apos;re looking
            for.
          </p>
        </motion.div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          <AnimatePresence mode="popLayout">
            {filtered.map((integration, index) => {
              const Icon = CATEGORY_ICON_MAP[integration.category]
              const iconBg = ICON_BG_COLORS[integration.category]

              return (
                <motion.div
                  key={integration.id}
                  layout
                  initial={{ opacity: 0, y: 16, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.95, transition: { duration: 0.15 } }}
                  transition={{
                    duration: 0.3,
                    delay: index * 0.04,
                    ease: [0.25, 0.46, 0.45, 0.94],
                  }}
                >
                  <Card
                    className="h-full cursor-pointer hover:shadow-md hover:border-emerald-200 dark:hover:border-emerald-800 transition-all duration-200 group"
                    onClick={() => handleCardClick(integration)}
                  >
                    <CardContent className="p-4 flex flex-col gap-3">
                      {/* Top: Icon + Badges */}
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-3">
                          <div
                            className={`flex items-center justify-center w-10 h-10 rounded-lg ${iconBg} text-white font-bold text-base shrink-0`}
                          >
                            {integration.name[0]}
                          </div>
                          <div className="min-w-0">
                            <p className="font-semibold text-sm truncate">
                              {integration.name}
                            </p>
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {integration.isPremium && (
                            <Badge className="bg-amber-100 text-amber-700 border-amber-200 dark:bg-amber-950 dark:text-amber-300 dark:border-amber-800 text-[10px] px-1.5 py-0">
                              Pro
                            </Badge>
                          )}
                          {integration.liveVerified && (
                            <Badge className="bg-emerald-100 text-emerald-700 border-emerald-200 dark:bg-emerald-950 dark:text-emerald-300 dark:border-emerald-800 text-[10px] px-1.5 py-0">
                              Tested live
                            </Badge>
                          )}
                        </div>
                      </div>

                      {/* Description */}
                      <p className="text-xs text-muted-foreground line-clamp-2 leading-relaxed">
                        {integration.description}
                      </p>

                      {/* Footer: Category + Action */}
                      <div className="flex items-center justify-between mt-auto pt-1">
                        <Badge
                          variant="secondary"
                          className={`text-[10px] px-1.5 py-0 ${CATEGORY_COLORS[integration.category]}`}
                        >
                          <Icon className="size-2.5 mr-1" />
                          {integration.category.charAt(0).toUpperCase() +
                            integration.category.slice(1)}
                        </Badge>

                        <Button
                          variant="outline"
                          size="sm"
                          className="text-xs h-7 text-emerald-600 border-emerald-200 hover:bg-emerald-50 dark:text-emerald-400 dark:border-emerald-800 dark:hover:bg-emerald-950"
                          onClick={(e) => {
                            e.stopPropagation()
                            navigate('credentials', { connect: integration.key })
                          }}
                        >
                          Connect
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                </motion.div>
              )
            })}
          </AnimatePresence>
        </div>
      )}

      {/* Detail Dialog */}
      <IntegrationDetailDialog
        integration={detailIntegration}
        open={detailOpen}
        onOpenChange={setDetailOpen}
      />
    </div>
  )
}
