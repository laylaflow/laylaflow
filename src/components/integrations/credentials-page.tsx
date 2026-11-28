'use client'

import { useState, useMemo, useEffect, useRef } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import { toast } from 'sonner'
import {
  Plus,
  CheckCircle2,
  XCircle,
  Trash2,
  TestTube2,
  Eye,
  EyeOff,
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
  type LucideIcon,
} from 'lucide-react'
import { useAppStore } from '@/lib/store'
import { ApiClientError, api } from '@/lib/api-client'
import { AuthType, IntegrationCategory, type Credential } from '@/lib/types'
import { Card, CardContent } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

// ===== Helpers =====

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

const AUTH_TYPE_LABELS: Record<AuthType, string> = {
  none: 'No authentication',
  oauth2: 'OAuth',
  api_key: 'API Key',
  basic_auth: 'Basic Auth',
  bearer_token: 'Bearer',
}

function isSensitiveCredentialField(name: string): boolean {
  return /(?:secret|token|password|api[_-]?key|passkey)/i.test(name) || name.toLowerCase() === 'appkey'
}

function formatTimeAgo(isoString: string | null): string {
  if (!isoString) return 'Never'
  const diff = Date.now() - new Date(isoString).getTime()
  const mins = Math.floor(diff / 60000)
  if (mins < 1) return 'Just now'
  if (mins < 60) return `${mins}m ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  return `${days}d ago`
}

// ===== Add Credential Dialog =====

export function AddCredentialDialog({
  open,
  onOpenChange,
  initialIntegrationKey,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Integration chosen in the marketplace; preselected when the dialog opens. */
  initialIntegrationKey?: string
}) {
  const { integrations, addCredential, selectedProjectId } = useAppStore()
  const [integrationId, setIntegrationId] = useState('')
  const [credentialName, setCredentialName] = useState('')
  const [authType, setAuthType] = useState<AuthType | ''>('')
  const [apiKey, setApiKey] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [token, setToken] = useState('')
  const [trustedPricingRegion, setTrustedPricingRegion] = useState('')
  const [trustedPricingTier, setTrustedPricingTier] = useState('')
  const [trustedPricingRateType, setTrustedPricingRateType] = useState('')
  /** Per-integration extra fields from the manifest's inputFields (e.g.
   *  Shopify shop, Jira site, QuickBooks clientId/clientSecret/refreshToken/realmId).
   *  These are stored in the encrypted credential data and reach the connector
   *  at runtime via ctx.auth. Without this, connectors that need extra metadata
   *  beyond the standard authType fields would fail in production. */
  const [extraFields, setExtraFields] = useState<Record<string, string>>({})
  const [showApiKey, setShowApiKey] = useState(false)
  const [showToken, setShowToken] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [isSaving, setIsSaving] = useState(false)

  const selectedIntegration = integrations.find(i => i.key === integrationId)
  const inputFields = selectedIntegration?.inputFields ?? []
  const hasLaylaFlowOAuth = selectedIntegration?.oauthManaged === true
  /** The provider is supported but the server has no client ID/secret for it yet. */
  const oauthNotSetUp = hasLaylaFlowOAuth && selectedIntegration?.oauthConfigured === false
  const requiresMetaOAuth = ['facebook_pages', 'facebook_messenger', 'facebook_lead_ads', 'instagram'].includes(integrationId)
  const supportedAuthTypes = (selectedIntegration?.authTypes || []).filter((type): type is AuthType => type in AUTH_TYPE_LABELS)
  /** True when this OAuth2 integration needs manual field entry (no LaylaFlow-level OAuth app). */
  const needsManualOAuthFields = authType === 'oauth2' && !hasLaylaFlowOAuth
  const usesClientCredentialPair = inputFields.some(field => field.name === 'clientId' && field.required)
    && inputFields.some(field => field.name === 'clientSecret' && field.required)

  useEffect(() => {
    if (!open || !initialIntegrationKey) return
    const target = integrations.find(i => i.key === initialIntegrationKey)
    if (!target) return
    setIntegrationId(target.key)
    setCredentialName(prev => prev || `${target.name} connection`)
    setExtraFields({})
    const types = (target.authTypes || []).filter((type): type is AuthType => type in AUTH_TYPE_LABELS)
    setAuthType(types.length === 1 ? types[0] : (types.includes('oauth2') && target.oauthManaged ? 'oauth2' : ''))
  }, [open, initialIntegrationKey, integrations])

  const resetForm = () => {
    setIntegrationId('')
    setCredentialName('')
    setAuthType('')
    setApiKey('')
    setUsername('')
    setPassword('')
    setToken('')
    setTrustedPricingRegion('')
    setTrustedPricingTier('')
    setTrustedPricingRateType('')
    setExtraFields({})
    setShowApiKey(false)
    setShowToken(false)
    setShowPassword(false)
  }

  const handleConnectOAuth = async () => {
    if (!integrationId) { toast.error('Select an integration first'); return }
    if (!selectedProjectId) { toast.error('Select a project before connecting'); return }
    setIsSaving(true)
    try {
      const response = await api.get<{ authorizationUrl: string }>(`/api/v1/oauth/authorize?integration=${encodeURIComponent(integrationId)}&project_id=${encodeURIComponent(selectedProjectId)}`)
      if (!response.success || !response.data?.authorizationUrl) throw new Error('OAuth authorization URL was not returned')
      window.location.assign(response.data.authorizationUrl)
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : 'Unable to start OAuth connection')
      setIsSaving(false)
    }
  }

  const handleSave = async () => {
    if (!integrationId || !credentialName || !authType) {
      toast.error('Please fill in all required fields')
      return
    }

    if (!selectedProjectId) { toast.error('Select a project before adding a credential'); return }

    setIsSaving(true)
    try {
      // Build the credential data object. Standard authType fields are always
      // included; per-integration inputFields (shop, site, clientId, etc.) are
      // added only when they have a value. These reach the connector at runtime
      // via ctx.auth (the decrypted credential data). Without this, connectors
      // that need extra metadata beyond the standard fields would fail in
      // production because the fields never reach them.
      const data: Record<string, unknown> = { apiKey, username, password, token }
      if (trustedPricingRegion.trim()) data.trustedPricingRegion = trustedPricingRegion.trim()
      if (trustedPricingTier.trim()) data.trustedPricingTier = trustedPricingTier.trim()
      if (trustedPricingRateType.trim()) data.trustedPricingRateType = trustedPricingRateType.trim()
      for (const [key, value] of Object.entries(extraFields)) {
        if (value.trim()) data[key] = value.trim()
      }
      const created = await addCredential({
        projectId: selectedProjectId,
        integrationId,
        name: credentialName,
        authType,
        data,
      })
      if (!created) { toast.error('Failed to add credential'); return }
      toast.success(`Credential "${credentialName}" added successfully`)
      resetForm()
      onOpenChange(false)
    } catch (err) {
      if (err instanceof ApiClientError) {
        toast.error(err.message)
      } else {
        toast.error('Failed to add credential')
      }
    } finally {
      setIsSaving(false)
    }
  }

  const handleOpenChange = (v: boolean) => {
    if (!v) resetForm()
    onOpenChange(v)
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Add Credential</DialogTitle>
          <DialogDescription>
            Configure authentication for an integration.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {/* Integration Select */}
          <div className="space-y-2">
            <Label htmlFor="integration">Integration</Label>
            <Select value={integrationId} onValueChange={(v) => { setIntegrationId(v); setAuthType(''); setExtraFields({}) }}>
              <SelectTrigger id="integration" className="w-full">
                <SelectValue placeholder="Select integration" />
              </SelectTrigger>
              <SelectContent>
                {integrations.map((int) => (
                  <SelectItem key={int.key} value={int.key}>
                    {int.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Credential Name */}
          <div className="space-y-2">
            <Label htmlFor="cred-name">Credential Name</Label>
            <Input
              id="cred-name"
              placeholder="e.g. Production API Key"
              value={credentialName}
              onChange={(e) => setCredentialName(e.target.value)}
            />
          </div>

          {/* Auth Type Select */}
          <div className="space-y-2">
            <Label htmlFor="auth-type">Auth Type</Label>
            <Select
              value={authType}
              onValueChange={(v) => setAuthType(v as AuthType)}
            >
              <SelectTrigger id="auth-type" className="w-full">
                <SelectValue placeholder="Select auth type" />
              </SelectTrigger>
              <SelectContent>
                {supportedAuthTypes.map(type => <SelectItem key={type} value={type}>{AUTH_TYPE_LABELS[type]}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>

          {/* Dynamic Fields */}
          {authType === 'api_key' && !usesClientCredentialPair && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              className="space-y-2"
            >
              <Label htmlFor="api-key">API Key</Label>
              <div className="relative">
                <Input
                  id="api-key"
                  type={showApiKey ? 'text' : 'password'}
                  placeholder="sk-..."
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  className="pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowApiKey(!showApiKey)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  {showApiKey ? (
                    <EyeOff className="size-4" />
                  ) : (
                    <Eye className="size-4" />
                  )}
                </button>
              </div>
            </motion.div>
          )}

          {authType === 'api_key' && ['openai', 'anthropic', 'gemini'].includes(integrationId) && (
            <div className="space-y-3 rounded-md border p-3">
              <div>
                <p className="text-sm font-medium">Trusted billing scope (optional)</p>
                <p className="text-xs text-muted-foreground">
                  Set these from your provider account or contract. They are encrypted with this credential and used only when the provider omits the corresponding billing dimension. Do not guess.
                </p>
              </div>
              <div className="space-y-1">
                <Label htmlFor="trusted-pricing-region">Processing region</Label>
                <Input id="trusted-pricing-region" placeholder="e.g. us-east-1" value={trustedPricingRegion} onChange={(e) => setTrustedPricingRegion(e.target.value)} maxLength={80} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="trusted-pricing-tier">Service tier</Label>
                <Input id="trusted-pricing-tier" placeholder="e.g. standard, batch, flex" value={trustedPricingTier} onChange={(e) => setTrustedPricingTier(e.target.value)} maxLength={80} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="trusted-pricing-rate-type">Rate type</Label>
                <Input id="trusted-pricing-rate-type" placeholder="e.g. standard, negotiated" value={trustedPricingRateType} onChange={(e) => setTrustedPricingRateType(e.target.value)} maxLength={80} />
              </div>
            </div>
          )}

          {authType === 'oauth2' && hasLaylaFlowOAuth && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              className="rounded-md border border-emerald-200 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-950/40 p-3"
            >
              <p className="text-sm text-emerald-700 dark:text-emerald-300">
                {oauthNotSetUp
                  ? `${selectedIntegration?.name} sign-in is not set up on this server yet. An admin needs to add its OAuth client ID and secret first.`
                  : 'You will be redirected to authorize this integration. No additional credentials are required.'}
              </p>
            </motion.div>
          )}

          {authType === 'oauth2' && !hasLaylaFlowOAuth && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              className="rounded-md border border-amber-200 bg-amber-50 dark:border-amber-800 dark:bg-amber-950/40 p-3"
            >
              <p className="text-sm text-amber-700 dark:text-amber-300">
                This integration uses OAuth2 but does not have a LaylaFlow-managed
                OAuth app. Enter your own app credentials below — you need to
                create an OAuth app on the provider&rsquo;s developer portal first.
              </p>
            </motion.div>
          )}

          {authType === 'basic_auth' && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              className="space-y-3"
            >
              <div className="space-y-2">
                <Label htmlFor="username">Username</Label>
                <Input
                  id="username"
                  placeholder="admin"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="password">Password</Label>
                <div className="relative">
                  <Input
                    id="password"
                    type={showPassword ? 'text' : 'password'}
                    placeholder="Enter password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    {showPassword ? (
                      <EyeOff className="size-4" />
                    ) : (
                      <Eye className="size-4" />
                    )}
                  </button>
                </div>
              </div>
            </motion.div>
          )}

          {authType === 'bearer_token' && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              className="space-y-2"
            >
              <Label htmlFor="token">Token</Label>
              <div className="relative">
                <Input
                  id="token"
                  type={showToken ? 'text' : 'password'}
                  placeholder="eyJhbG..."
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  className="pr-10"
                />
                <button
                  type="button"
                  onClick={() => setShowToken(!showToken)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  {showToken ? (
                    <EyeOff className="size-4" />
                  ) : (
                    <Eye className="size-4" />
                  )}
                </button>
              </div>
            </motion.div>
          )}

          {/* Per-integration extra fields from the manifest's inputFields.
              These are the per-connection metadata the connector needs beyond
              the standard authType fields (e.g. Shopify shop domain, Jira site,
              QuickBooks clientId/clientSecret/refreshToken/realmId, M-Pesa
              shortcode/passkey). They are stored in the encrypted credential
              data and reach the connector at runtime via ctx.auth. */}
          {inputFields.length > 0 && (authType === 'none' || authType === 'api_key' || authType === 'basic_auth' || authType === 'bearer_token' || needsManualOAuthFields) && (
            <div className="space-y-3 rounded-md border p-3">
              {inputFields.map((field) => (
                <div key={field.name} className="space-y-1">
                  <Label htmlFor={`extra-${field.name}`}>
                    {field.label}
                    {field.required && <span className="ml-1 text-rose-500">*</span>}
                  </Label>
                  <Input
                    id={`extra-${field.name}`}
                    type={isSensitiveCredentialField(field.name) ? 'password' : 'text'}
                    placeholder={field.placeholder || field.label}
                    value={extraFields[field.name] || ''}
                    onChange={(e) => setExtraFields(prev => ({ ...prev, [field.name]: e.target.value }))}
                  />
                  {field.description && (
                    <p className="text-xs text-muted-foreground">{field.description}</p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {oauthNotSetUp && requiresMetaOAuth && (
          <div role="status" className="rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
            <strong>Meta OAuth is not configured yet.</strong> Add <code>META_APP_ID</code> and <code>META_APP_SECRET</code> to the <code>laylaflow-app</code> service in Railway, then redeploy. In your Meta app, register your LaylaFlow callback URL ending in <code>/api/v1/oauth/callback</code>.
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => handleOpenChange(false)}>
            Cancel
          </Button>
          {authType === 'oauth2' && hasLaylaFlowOAuth ? (
            <Button
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
              onClick={handleConnectOAuth}
              disabled={isSaving || !integrationId || !selectedProjectId || oauthNotSetUp}
            >
              {isSaving ? 'Connecting...' : oauthNotSetUp ? 'OAuth not set up yet' : 'Connect with OAuth'}
            </Button>
          ) : (
            <Button
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
              onClick={handleSave}
              disabled={isSaving}
            >
              {isSaving ? 'Saving...' : 'Save Credential'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

// ===== Main Component =====

export default function CredentialsPage() {
  const { credentials, integrations, removeCredential, testCredential, selectedProjectId, selectProject, navigate } = useAppStore()
  const connectKey = useAppStore((s) => s.currentPageParams.connect)
  const reconnectCredentialId = useAppStore((s) => s.currentPageParams.reconnectCredentialId)
  const reconnectProjectId = useAppStore((s) => s.currentPageParams.reconnectProjectId)
  const reconnectIntegrationId = useAppStore((s) => s.currentPageParams.reconnectIntegrationId)
  const [addOpen, setAddOpen] = useState(Boolean(connectKey))
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [reconnectingId, setReconnectingId] = useState<string | null>(null)
  const autoReconnectStarted = useRef<string | null>(null)

  // Sort: valid first
  const sorted = useMemo(() => {
    return [...credentials].sort((a, b) => {
      if (a.isValid === b.isValid) return 0
      return a.isValid ? -1 : 1
    })
  }, [credentials])

  const getIntegration = (integrationId: string) => {
    return integrations.find((i) => i.key === integrationId)
  }

  const handleDelete = async (cred: Credential) => {
    setDeletingId(cred.id)
    try {
      const removed = await removeCredential(cred.id)
      if (!removed) { toast.error('Failed to remove credential'); return }
      toast.success(`Credential "${cred.name}" removed`)
    } catch {
      toast.error('Failed to remove credential')
    } finally {
      setDeletingId(null)
    }
  }

  const handleReconnect = async (cred: Credential) => {
    const integration = getIntegration(cred.integrationId)
    if (!integration?.oauthManaged || integration.oauthConfigured === false) {
      toast.error('This connection does not support LaylaFlow-managed OAuth reconnection')
      return
    }
    const projectId = cred.projectId || selectedProjectId
    if (!projectId) { toast.error('Select the project that owns this connection'); return }
    setReconnectingId(cred.id)
    try {
      const query = new URLSearchParams({ integration: cred.integrationId, project_id: projectId, credential_id: cred.id })
      const response = await api.get<{ authorizationUrl: string }>('/api/v1/oauth/authorize?' + query.toString())
      if (!response.success || !response.data?.authorizationUrl) throw new Error('OAuth authorization URL was not returned')
      window.location.assign(response.data.authorizationUrl)
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : 'Unable to start account reconnection')
      setReconnectingId(null)
    }
  }

  useEffect(() => {
    if (!reconnectCredentialId || autoReconnectStarted.current === reconnectCredentialId) return
    const credential = credentials.find(item => item.id === reconnectCredentialId)
    const projectId = reconnectProjectId || credential?.projectId
    const integrationId = reconnectIntegrationId || credential?.integrationId
    if (!projectId || !integrationId) return
    autoReconnectStarted.current = reconnectCredentialId
    setReconnectingId(reconnectCredentialId)
    void (async () => {
      try {
        if (selectedProjectId !== projectId) selectProject(projectId)
        const query = new URLSearchParams({ integration: integrationId, project_id: projectId, credential_id: reconnectCredentialId })
        const response = await api.get<{ authorizationUrl: string }>('/api/v1/oauth/authorize?' + query.toString())
        if (!response.success || !response.data?.authorizationUrl) throw new Error('OAuth authorization URL was not returned')
        window.location.assign(response.data.authorizationUrl)
      } catch (err) {
        toast.error(err instanceof ApiClientError ? err.message : 'Unable to start account reconnection')
        navigate('credentials')
        setReconnectingId(null)
      }
    })()
  }, [reconnectCredentialId, reconnectProjectId, reconnectIntegrationId, credentials, selectedProjectId, selectProject, navigate])

  const handleTest = async (cred: Credential) => {
    try {
      const valid = await testCredential(cred.id)
      if (!valid) { toast.error(`Test failed for "${cred.name}"`); return }
      toast.success(`Test successful for "${cred.name}"`)
    } catch {
      toast.error('Test failed')
    }
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Credentials</h1>
          <p className="text-muted-foreground mt-1">
            Manage authentication credentials for your integrations.
          </p>
        </div>
        <Button
          className="bg-emerald-600 hover:bg-emerald-700 text-white"
          onClick={() => setAddOpen(true)}
        >
          <Plus className="size-4 mr-2" />
          Add Credential
        </Button>
      </div>

      {reconnectingId && <div className="rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900">Starting secure OAuth reconnection for this account…</div>}

      {/* Credentials List */}
      {sorted.length === 0 ? (
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          className="flex flex-col items-center justify-center py-16 text-center"
        >
          <div className="rounded-full bg-slate-100 dark:bg-slate-800 p-4 mb-4">
            <Database className="size-8 text-muted-foreground" />
          </div>
          <h3 className="text-lg font-semibold">No credentials yet</h3>
          <p className="text-muted-foreground mt-1 max-w-sm">
            Add your first credential to connect an integration.
          </p>
        </motion.div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <AnimatePresence mode="popLayout">
            {sorted.map((cred, index) => {
              const integration = getIntegration(cred.integrationId)
              const category = (integration?.category ?? 'utility') as IntegrationCategory
              const Icon = CATEGORY_ICON_MAP[category]
              const iconBg = ICON_BG_COLORS[category]

              return (
                <motion.div
                  key={cred.id}
                  layout
                  initial={{ opacity: 0, y: 16, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.95, transition: { duration: 0.15 } }}
                  transition={{
                    duration: 0.3,
                    delay: index * 0.05,
                    ease: [0.25, 0.46, 0.45, 0.94],
                  }}
                >
                  <Card className="h-full transition-shadow hover:shadow-md">
                    <CardContent className="p-4 flex flex-col gap-3">
                      {/* Top row: Icon + Name + Status */}
                      <div className="flex items-start gap-3">
                        <div
                          className={`flex items-center justify-center w-10 h-10 rounded-lg ${iconBg} text-white shrink-0`}
                        >
                          <Icon className="size-5" />
                        </div>
                        <div className="min-w-0 flex-1">
                          <p className="font-semibold text-sm truncate">
                            {cred.name}
                          </p>
                          <p className="text-xs text-muted-foreground truncate">
                            {integration?.name ?? cred.integrationId}
                          </p>
                        </div>
                        {cred.isValid ? (
                          <CheckCircle2 className="size-5 text-emerald-500 shrink-0" />
                        ) : (
                          <XCircle className="size-5 text-rose-500 shrink-0" />
                        )}
                      </div>

                      {/* Auth type badge + last tested */}
                      <div className="flex items-center gap-2 flex-wrap">
                        <Badge variant="secondary" className="text-[10px]">
                          {AUTH_TYPE_LABELS[cred.authType]}
                        </Badge>
                        <span className="text-[11px] text-muted-foreground">
                          Tested {formatTimeAgo(cred.lastTestedAt)}
                        </span>
                        {cred.tokenExpiresAt && (() => {
                          const expiry = Date.parse(cred.tokenExpiresAt)
                          const remaining = expiry - Date.now()
                          const label = remaining <= 0 ? 'Token expired' : remaining <= 24 * 60 * 60 * 1000 ? 'Expires within 24h' : remaining <= 7 * 24 * 60 * 60 * 1000 ? 'Expires within 7 days' : 'Token expires ' + new Date(expiry).toLocaleDateString()
                          const variant = remaining <= 24 * 60 * 60 * 1000 ? 'destructive' : 'secondary'
                          const badgeClass = remaining > 24 * 60 * 60 * 1000 && remaining <= 7 * 24 * 60 * 60 * 1000 ? 'text-[10px] border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300' : 'text-[10px]'
                          return <Badge variant={variant} className={badgeClass}>{label}</Badge>
                        })()}
                        {!cred.tokenExpiresAt && cred.authType === 'oauth2' && !cred.isValid && <Badge variant="destructive" className="text-[10px]">Reconnect required</Badge>}
                      </div>

                      {/* Error */}
                      {cred.lastError && (
                        <div className="rounded-md bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 p-2">
                          <p className="text-xs text-rose-600 dark:text-rose-400 break-words">
                            {cred.lastError}
                          </p>
                        </div>
                      )}

                      {cred.tokenRefreshError && <div className="rounded-md border border-amber-200 bg-amber-50 p-2"><p className="text-xs text-amber-800 break-words">Automatic token refresh failed: {cred.tokenRefreshError}</p></div>}

                      {/* Actions */}
                      <div className="flex items-center gap-2 mt-auto pt-1">
                        {cred.authType === 'oauth2' && integration?.oauthManaged && integration.oauthConfigured !== false && (!cred.isValid || Boolean(cred.tokenExpiresAt && Date.parse(cred.tokenExpiresAt) - Date.now() <= 7 * 24 * 60 * 60 * 1000)) && <Button variant="outline" size="sm" className="text-xs h-8 flex-1" onClick={() => handleReconnect(cred)} disabled={reconnectingId === cred.id}>{reconnectingId === cred.id ? 'Connecting…' : 'Reconnect'}</Button>}
                        <Button
                          variant="outline"
                          size="sm"
                          className="text-xs h-8 flex-1"
                          onClick={() => handleTest(cred)}
                        >
                          <TestTube2 className="size-3.5 mr-1.5" />
                          Test
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          className="text-xs h-8 text-rose-600 border-rose-200 hover:bg-rose-50 hover:text-rose-700 dark:text-rose-400 dark:border-rose-800 dark:hover:bg-rose-950 dark:hover:text-rose-300"
                          onClick={() => handleDelete(cred)}
                          disabled={deletingId === cred.id}
                        >
                          <Trash2 className="size-3.5 mr-1.5" />
                          Delete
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

      {/* Add Credential Dialog */}
      <AddCredentialDialog open={addOpen} onOpenChange={setAddOpen} initialIntegrationKey={connectKey} />
    </div>
  )
}
