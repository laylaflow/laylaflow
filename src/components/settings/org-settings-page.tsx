'use client'

import { useState } from 'react'
import { motion } from 'framer-motion'
import {
  Building2,
  Users,
  UserPlus,
  Copy,
  Check,
  Trash2,
  MoreHorizontal,
  Shield,
  Send,
  Clock,
  ScrollText,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react'
import { useAppStore } from '@/lib/store'
import { useI18n } from '@/lib/i18n/provider'
import { AutomationPauseCard } from '@/components/settings/automation-pause-card'
import { AutoDiagnosisCard } from '@/components/settings/auto-diagnosis-card'
import { ScimCard } from '@/components/settings/scim-card'
import { api, ApiClientError } from '@/lib/api-client'
import type { OrgMember } from '@/lib/types'
import type { AuditEventRow } from '@/services/audit-log-read'
import { toast } from 'sonner'

import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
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

type Translate = (key: string, vars?: Record<string, string | number>, fallback?: string) => string

function relativeTime(dateStr: string | null, t: Translate, formatRelative: (v: Date | string | number) => string): string {
  if (!dateStr) return t('orgSettings.never')
  return formatRelative(dateStr)
}

function isExpired(dateStr: string | null): boolean {
  return Boolean(dateStr) && new Date(dateStr as string).getTime() - Date.now() <= 0
}

function expiryLabel(dateStr: string | null, t: Translate): string {
  if (!dateStr) return t('orgSettings.expiry.none')
  const diff = new Date(dateStr).getTime() - Date.now()
  if (diff <= 0) return t('orgSettings.expiry.expired')
  const days = Math.ceil(diff / 86_400_000)
  if (days <= 1) return t('orgSettings.expiry.today')
  return t('orgSettings.expiry.inDays', { days })
}

const AVATAR_COLORS = [
  'bg-emerald-500',
  'bg-teal-500',
  'bg-amber-500',
  'bg-rose-500',
  'bg-violet-500',
  'bg-orange-500',
]

function getAvatarColor(name: string): string {
  let hash = 0
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash)
  }
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length]
}

const roleBadgeClass: Record<string, string> = {
  owner: 'bg-emerald-100 text-emerald-700 border-emerald-200',
  admin: 'bg-teal-100 text-teal-700 border-teal-200',
  member: 'bg-slate-100 text-slate-600 border-slate-200',
  viewer: 'bg-sky-100 text-sky-700 border-sky-200',
}

export default function OrgSettingsPage() {
  const { t, formatRelative } = useI18n()
  const { org, user, members, navigate } = useAppStore()
  const activeMembers = members.filter((m) => m.status !== 'invited')
  const pendingInvites = members.filter((m) => m.status === 'invited')
  const [inviteEmail, setInviteEmail] = useState('')
  const [inviteRole, setInviteRole] = useState('member')
  const [inviteOpen, setInviteOpen] = useState(false)
  const [copiedSlug, setCopiedSlug] = useState(false)
  const [isInviting, setIsInviting] = useState(false)
  const [orgName, setOrgName] = useState(org?.name ?? '')
  const [isSavingOrg, setIsSavingOrg] = useState(false)
  const [inviteActionId, setInviteActionId] = useState<string | null>(null)
  const [revokeTarget, setRevokeTarget] = useState<OrgMember | null>(null)
  const [inviteLinkShown, setInviteLinkShown] = useState<{ email: string; link: string } | null>(null)
  const [copiedLink, setCopiedLink] = useState(false)

  const [activeTab, setActiveTab] = useState('members')
  const [auditEvents, setAuditEvents] = useState<AuditEventRow[] | null>(null)
  const [auditPagination, setAuditPagination] = useState<{ page: number; total: number; totalPages: number } | null>(null)
  const [auditLoading, setAuditLoading] = useState(false)
  const [auditPage, setAuditPage] = useState(1)
  const [auditFilters, setAuditFilters] = useState({ action: '', userId: 'any', resourceType: '', from: '', to: '' })

  const canReadAudit = user?.role === 'owner' || user?.role === 'admin'

  const handleInvite = async () => {
    if (!inviteEmail) return
    setIsInviting(true)
    try {
      await api.post('/api/v1/organizations/members', { email: inviteEmail, role: inviteRole })
      toast.success(t('orgSettings.toast.inviteSent', { email: inviteEmail }))
      setInviteEmail('')
      setInviteRole('member')
      setInviteOpen(false)
      await useAppStore.getState().restoreSession()
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : t('orgSettings.toast.inviteFailed'))
    } finally {
      setIsInviting(false)
    }
  }

  const handleCopySlug = () => {
    if (org?.slug) {
      navigator.clipboard?.writeText(org.slug)
      setCopiedSlug(true)
      toast.success(t('orgSettings.toast.slugCopied'))
      setTimeout(() => setCopiedSlug(false), 2000)
    }
  }

  const handleResendInvite = async (invite: OrgMember) => {
    setInviteActionId(invite.id)
    try {
      const res = await api.post<{ resent: boolean; inviteLink?: string }>('/api/v1/organizations/members/invites', {
        inviteId: invite.id,
      })
      if (res.success && res.data?.inviteLink) {
        // The provider refused a second email because an auth user already
        // exists for this address. The fresh invite link completes the same
        // signup flow; show it once instead of emailing it.
        setInviteLinkShown({ email: invite.email, link: res.data.inviteLink })
        setCopiedLink(false)
      } else {
        toast.success(t('orgSettings.toast.inviteResent', { email: invite.email }))
      }
      await useAppStore.getState().restoreSession()
    } catch (err) {
      toast.error(err instanceof ApiClientError ? (err as ApiClientError).message : t('orgSettings.toast.resendFailed'))
    } finally {
      setInviteActionId(null)
    }
  }

  const handleRevokeInvite = async () => {
    if (!revokeTarget) return
    setInviteActionId(revokeTarget.id)
    try {
      await api.delete(`/api/v1/organizations/members/invites?inviteId=${revokeTarget.id}`)
      toast.success(t('orgSettings.toast.inviteRevoked', { email: revokeTarget.email }))
      await useAppStore.getState().restoreSession()
    } catch (err) {
      toast.error(err instanceof ApiClientError ? (err as ApiClientError).message : t('orgSettings.toast.revokeFailed'))
    } finally {
      setInviteActionId(null)
      setRevokeTarget(null)
    }
  }

  const loadAudit = async (page: number) => {
    setAuditLoading(true)
    try {
      const params = new URLSearchParams()
      if (auditFilters.action.trim()) params.set('action', auditFilters.action.trim())
      if (auditFilters.userId && auditFilters.userId !== 'any') params.set('userId', auditFilters.userId)
      if (auditFilters.resourceType.trim()) params.set('resourceType', auditFilters.resourceType.trim())
      if (auditFilters.from) params.set('from', new Date(auditFilters.from).toISOString())
      if (auditFilters.to) params.set('to', new Date(auditFilters.to).toISOString())
      params.set('page', String(page))
      params.set('pageSize', '25')
      const res = await api.get<{ data: AuditEventRow[]; pagination: { page: number; total: number; totalPages: number } }>(
        `/api/v1/organizations/${org?.id}/audit?${params.toString()}`,
      )
      if (res.success && res.data) {
        setAuditEvents(res.data.data)
        setAuditPagination({ page: res.data.pagination.page, total: res.data.pagination.total, totalPages: res.data.pagination.totalPages })
        setAuditPage(res.data.pagination.page)
      } else {
        toast.error(t('orgSettings.audit.loadFailed'))
      }
    } catch (err) {
      toast.error(err instanceof ApiClientError ? (err as ApiClientError).message : t('orgSettings.audit.loadFailed'))
    } finally {
      setAuditLoading(false)
    }
  }

  const memberName = (userId: string | null): string => {
    if (!userId) return t('orgSettings.audit.system')
    const member = members.find((m) => m.userId === userId)
    return member ? member.displayName : t('orgSettings.audit.unknownUser')
  }

  return (
    <div className="min-h-screen bg-slate-50 p-4 md:p-6 lg:p-8">
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3 }}
        className="mx-auto max-w-5xl space-y-6"
      >
        {/* Header */}
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-100">
            <Building2 className="h-5 w-5 text-emerald-600" />
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              {t('orgSettings.title')}
            </h1>
            <p className="text-sm text-slate-500">
              {t('orgSettings.subtitle')}
            </p>
          </div>
        </div>

        {/* Tabs */}
        <Tabs value={activeTab} onValueChange={(value) => {
          setActiveTab(value)
          if (value === 'audit' && canReadAudit && auditEvents === null && !auditLoading) void loadAudit(1)
        }}>
          <TabsList className="w-full justify-start rounded-lg bg-white p-1 shadow-sm border border-slate-200">
            <TabsTrigger
              value="members"
              className="data-[state=active]:bg-emerald-50 data-[state=active]:text-emerald-700 data-[state=active]:shadow-sm gap-2"
            >
              <Users className="h-4 w-4" />
              {t('orgSettings.tab.members')}
            </TabsTrigger>
            {canReadAudit && (
              <TabsTrigger
                value="audit"
                className="data-[state=active]:bg-emerald-50 data-[state=active]:text-emerald-700 data-[state=active]:shadow-sm gap-2"
              >
                <ScrollText className="h-4 w-4" />
                {t('orgSettings.tab.audit')}
              </TabsTrigger>
            )}
            <TabsTrigger
              value="general"
              className="data-[state=active]:bg-emerald-50 data-[state=active]:text-emerald-700 data-[state=active]:shadow-sm gap-2"
            >
              <Building2 className="h-4 w-4" />
              {t('orgSettings.tab.general')}
            </TabsTrigger>
          </TabsList>

          {/* Members Tab */}
          <TabsContent value="members" className="mt-6">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-4">
                <div>
                  <CardTitle className="text-lg">{t('orgSettings.team.title')}</CardTitle>
                  <CardDescription>
                    {t(activeMembers.length === 1 ? 'orgSettings.team.countOne' : 'orgSettings.team.countOther', { count: activeMembers.length })}
                  </CardDescription>
                </div>
                <Dialog open={inviteOpen} onOpenChange={setInviteOpen}>
                  <DialogTrigger asChild>
                    <Button className="gap-2 bg-emerald-600 hover:bg-emerald-700">
                      <UserPlus className="h-4 w-4" />
                      {t('orgSettings.invite.button')}
                    </Button>
                  </DialogTrigger>
                  <DialogContent>
                    <DialogHeader>
                      <DialogTitle>{t('orgSettings.invite.title')}</DialogTitle>
                      <DialogDescription>
                        {t('orgSettings.invite.help')}
                      </DialogDescription>
                    </DialogHeader>
                    <div className="space-y-4 py-4">
                      <div className="space-y-2">
                        <Label htmlFor="invite-email">{t('orgSettings.invite.email')}</Label>
                        <Input
                          id="invite-email"
                          type="email"
                          placeholder="colleague@company.com"
                          value={inviteEmail}
                          onChange={(e) => setInviteEmail(e.target.value)}
                          onKeyDown={(e) => e.key === 'Enter' && handleInvite()}
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="invite-role">{t('orgSettings.invite.role')}</Label>
                        <Select value={inviteRole} onValueChange={setInviteRole}>
                          <SelectTrigger id="invite-role">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="member">{t('orgSettings.role.member')}</SelectItem>
                            <SelectItem value="admin">{t('orgSettings.role.admin')}</SelectItem>
                            <SelectItem value="viewer">{t('orgSettings.role.viewerReadOnly')}</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                    <DialogFooter>
                      <Button variant="outline" onClick={() => setInviteOpen(false)}>
                        {t('common.cancel')}
                      </Button>
                      <Button
                        className="bg-emerald-600 hover:bg-emerald-700"
                        onClick={handleInvite}
                        disabled={!inviteEmail || isInviting}
                      >
                        {t('orgSettings.invite.send')}
                      </Button>
                    </DialogFooter>
                  </DialogContent>
                </Dialog>
              </CardHeader>
              <Separator />
              <CardContent className="p-0">
                <div className="max-h-96 overflow-y-auto">
                  <Table>
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead className="pl-6">{t('orgSettings.col.member')}</TableHead>
                        <TableHead>{t('orgSettings.col.role')}</TableHead>
                        <TableHead className="hidden md:table-cell">{t('orgSettings.col.lastSeen')}</TableHead>
                        <TableHead className="w-12"></TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {activeMembers.map((member) => (
                        <TableRow key={member.id}>
                          <TableCell className="pl-6">
                            <div className="flex items-center gap-3">
                              <div
                                className={`flex h-9 w-9 items-center justify-center rounded-full text-sm font-semibold text-white ${getAvatarColor(member.displayName)}`}
                              >
                                {member.displayName.charAt(0).toUpperCase()}
                              </div>
                              <div>
                                <p className="font-medium text-slate-900">
                                  {member.displayName}
                                </p>
                                <p className="text-sm text-slate-500">{member.email}</p>
                              </div>
                            </div>
                          </TableCell>
                          <TableCell>
                            <div className="flex items-center gap-1.5">
                              <Badge
                                variant="outline"
                                className={roleBadgeClass[member.role]}
                              >
                                {t(`orgSettings.role.${member.role}`, undefined, member.role)}
                              </Badge>
                              {member.status === 'suspended' && (
                                <Badge variant="outline" className="bg-rose-100 text-rose-700 border-rose-200">
                                  {t('orgSettings.suspended')}
                                </Badge>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className="hidden md:table-cell text-slate-500 text-sm">
                            {relativeTime(member.lastSeenAt, t, formatRelative)}
                          </TableCell>
                          <TableCell>
                            {member.role !== 'owner' && member.userId && (
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <Button variant="ghost" size="icon" className="h-8 w-8">
                                    <MoreHorizontal className="h-4 w-4" />
                                  </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end">
                                  {member.status === 'suspended' ? (
                                    <DropdownMenuItem
                                      onClick={async () => {
                                        try {
                                          await api.post('/api/v1/organizations/members/status', { userId: member.userId, action: 'reactivate' })
                                          toast.success(t('orgSettings.toast.reactivated', { name: member.displayName }))
                                          await useAppStore.getState().restoreSession()
                                        } catch (err) {
                                          toast.error(err instanceof ApiClientError ? (err as ApiClientError).message : t('orgSettings.toast.reactivateFailed'))
                                        }
                                      }}
                                    >
                                      <Shield className="mr-2 h-4 w-4" />
                                      {t('orgSettings.menu.reactivate')}
                                    </DropdownMenuItem>
                                  ) : (
                                    <>
                                      <DropdownMenuItem
                                        onClick={async () => {
                                          try {
                                            await api.patch('/api/v1/organizations/members', { userId: member.userId, role: 'admin' })
                                            toast.success(t('orgSettings.toast.isAdmin', { name: member.displayName }))
                                            await useAppStore.getState().restoreSession()
                                          } catch (err) {
                                            toast.error(err instanceof ApiClientError ? (err as ApiClientError).message : t('orgSettings.toast.roleFailed'))
                                          }
                                        }}
                                      >
                                        <Shield className="mr-2 h-4 w-4" />
                                        {t('orgSettings.menu.setAdmin')}
                                      </DropdownMenuItem>
                                      <DropdownMenuItem
                                        onClick={async () => {
                                          try {
                                            await api.patch('/api/v1/organizations/members', { userId: member.userId, role: 'member' })
                                            toast.success(t('orgSettings.toast.isMember', { name: member.displayName }))
                                            await useAppStore.getState().restoreSession()
                                          } catch (err) {
                                            toast.error(err instanceof ApiClientError ? (err as ApiClientError).message : t('orgSettings.toast.roleFailed'))
                                          }
                                        }}
                                      >
                                        <Shield className="mr-2 h-4 w-4" />
                                        {t('orgSettings.menu.setMember')}
                                      </DropdownMenuItem>
                                      <DropdownMenuItem
                                        onClick={async () => {
                                          try {
                                            await api.patch('/api/v1/organizations/members', { userId: member.userId, role: 'viewer' })
                                            toast.success(t('orgSettings.toast.isViewer', { name: member.displayName }))
                                            await useAppStore.getState().restoreSession()
                                          } catch (err) {
                                            toast.error(err instanceof ApiClientError ? (err as ApiClientError).message : t('orgSettings.toast.roleFailed'))
                                          }
                                        }}
                                      >
                                        <Shield className="mr-2 h-4 w-4" />
                                        {t('orgSettings.menu.setViewer')}
                                      </DropdownMenuItem>
                                      <DropdownMenuItem
                                        className="text-rose-600 focus:text-rose-600"
                                        onClick={async () => {
                                          try {
                                            await api.post('/api/v1/organizations/members/status', { userId: member.userId, action: 'suspend' })
                                            toast.success(t('orgSettings.toast.suspended', { name: member.displayName }))
                                            await useAppStore.getState().restoreSession()
                                          } catch (err) {
                                            toast.error(err instanceof ApiClientError ? (err as ApiClientError).message : t('orgSettings.toast.suspendFailed'))
                                          }
                                        }}
                                      >
                                        <Clock className="mr-2 h-4 w-4" />
                                        {t('orgSettings.menu.suspend')}
                                      </DropdownMenuItem>
                                    </>
                                  )}
                                  <DropdownMenuItem
                                    className="text-rose-600 focus:text-rose-600"
                                    onClick={async () => {
                                      try {
                                        await api.delete(`/api/v1/organizations/members?userId=${member.userId}`)
                                        toast.success(t('orgSettings.toast.removed', { name: member.displayName }))
                                        await useAppStore.getState().restoreSession()
                                      } catch (err) {
                                        toast.error(err instanceof ApiClientError ? (err as ApiClientError).message : t('orgSettings.toast.removeFailed'))
                                      }
                                    }}
                                  >
                                    <Trash2 className="mr-2 h-4 w-4" />
                                    {t('orgSettings.menu.remove')}
                                  </DropdownMenuItem>
                                </DropdownMenuContent>
                              </DropdownMenu>
                            )}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              </CardContent>
            </Card>

            {/* Pending invitations */}
            {pendingInvites.length > 0 && (
              <Card className="mt-6">
                <CardHeader className="pb-4">
                  <CardTitle className="text-lg">{t('orgSettings.pending.title')}</CardTitle>
                  <CardDescription>
                    {t(pendingInvites.length === 1 ? 'orgSettings.pending.countOne' : 'orgSettings.pending.countOther', { count: pendingInvites.length })}
                  </CardDescription>
                </CardHeader>
                <Separator />
                <CardContent className="p-0">
                  <div className="max-h-64 overflow-y-auto">
                    <Table>
                      <TableHeader>
                        <TableRow className="hover:bg-transparent">
                          <TableHead className="pl-6">{t('orgSettings.col.email')}</TableHead>
                          <TableHead>{t('orgSettings.col.role')}</TableHead>
                          <TableHead className="hidden md:table-cell">{t('orgSettings.col.status')}</TableHead>
                          <TableHead className="w-44"></TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {pendingInvites.map((invite) => (
                          <TableRow key={invite.id} data-testid="pending-invite-row">
                            <TableCell className="pl-6">
                              <div className="flex items-center gap-2">
                                <div className="flex h-8 w-8 items-center justify-center rounded-full bg-slate-100 text-slate-500">
                                  <Clock className="h-4 w-4" />
                                </div>
                                <span className="font-medium text-slate-900">{invite.email}</span>
                              </div>
                            </TableCell>
                            <TableCell>
                              <Badge variant="outline" className={roleBadgeClass[invite.role]}>
                                {t(`orgSettings.role.${invite.role}`, undefined, invite.role)}
                              </Badge>
                            </TableCell>
                            <TableCell className="hidden md:table-cell text-sm text-slate-500">
                              <span className={isExpired(invite.expiresAt) ? 'text-rose-600 font-medium' : undefined}>
                                {expiryLabel(invite.expiresAt, t)}
                              </span>
                            </TableCell>
                            <TableCell>
                              <div className="flex items-center justify-end gap-1">
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="h-8 gap-1.5"
                                  disabled={inviteActionId === invite.id || (invite.role === 'owner' && user?.role !== 'owner')}
                                  onClick={() => handleResendInvite(invite)}
                                  data-testid="resend-invite"
                                >
                                  <Send className="h-3.5 w-3.5" />
                                  {t('orgSettings.resend')}
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-8 gap-1.5 text-rose-600 hover:text-rose-700 hover:bg-rose-50"
                                  disabled={inviteActionId === invite.id || (invite.role === 'owner' && user?.role !== 'owner')}
                                  onClick={() => setRevokeTarget(invite)}
                                  data-testid="revoke-invite"
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                  {t('orgSettings.revoke')}
                                </Button>
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </CardContent>
              </Card>
            )}
          </TabsContent>

          {/* Audit Tab */}
          {canReadAudit && (
            <TabsContent value="audit" className="mt-6">
              <Card>
                <CardHeader className="pb-4">
                  <CardTitle className="text-lg">{t('orgSettings.audit.title')}</CardTitle>
                  <CardDescription>
                    {t('orgSettings.audit.help')}
                  </CardDescription>
                </CardHeader>
                <Separator />
                <CardContent className="pt-4 space-y-4">
                  <div className="grid gap-2 md:grid-cols-6" data-testid="audit-filters">
                    <Input
                      placeholder={t('orgSettings.audit.actionPlaceholder')}
                      value={auditFilters.action}
                      onChange={(e) => setAuditFilters({ ...auditFilters, action: e.target.value })}
                      onKeyDown={(e) => e.key === 'Enter' && loadAudit(1)}
                      aria-label={t('orgSettings.audit.filterAction')}
                    />
                    <Select value={auditFilters.userId} onValueChange={(value) => setAuditFilters({ ...auditFilters, userId: value })}>
                      <SelectTrigger aria-label={t('orgSettings.audit.filterMember')}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="any">{t('orgSettings.audit.anyone')}</SelectItem>
                        {members.filter((m) => m.userId).map((m) => (
                          <SelectItem key={m.id} value={m.userId!}>{m.displayName}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Input
                      placeholder={t('orgSettings.audit.resourcePlaceholder')}
                      value={auditFilters.resourceType}
                      onChange={(e) => setAuditFilters({ ...auditFilters, resourceType: e.target.value })}
                      onKeyDown={(e) => e.key === 'Enter' && loadAudit(1)}
                      aria-label={t('orgSettings.audit.filterResource')}
                    />
                    <Input
                      type="date"
                      value={auditFilters.from}
                      onChange={(e) => setAuditFilters({ ...auditFilters, from: e.target.value })}
                      aria-label={t('orgSettings.audit.fromDate')}
                    />
                    <Input
                      type="date"
                      value={auditFilters.to}
                      onChange={(e) => setAuditFilters({ ...auditFilters, to: e.target.value })}
                      aria-label={t('orgSettings.audit.toDate')}
                    />
                    <div className="flex gap-2">
                      <Button variant="outline" size="sm" className="flex-1" onClick={() => loadAudit(1)} disabled={auditLoading} data-testid="audit-apply">
                        {t('orgSettings.audit.apply')}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setAuditFilters({ action: '', userId: 'any', resourceType: '', from: '', to: '' })
                          setTimeout(() => loadAudit(1), 0)
                        }}
                        disabled={auditLoading}
                      >
                        {t('orgSettings.audit.reset')}
                      </Button>
                    </div>
                  </div>

                  {auditLoading && auditEvents === null ? (
                    <div className="flex items-center justify-center py-10 text-sm text-slate-500">
                      {t('orgSettings.audit.loading')}
                    </div>
                  ) : auditEvents !== null && auditEvents.length === 0 ? (
                    <div className="py-10 text-center text-sm text-slate-500">
                      {t('orgSettings.audit.empty')}
                    </div>
                  ) : auditEvents !== null ? (
                    <>
                      <div className="max-h-96 overflow-y-auto rounded-lg border border-slate-200">
                        <Table>
                          <TableHeader>
                            <TableRow className="hover:bg-transparent">
                              <TableHead className="pl-4">{t('orgSettings.audit.col.when')}</TableHead>
                              <TableHead>{t('orgSettings.audit.col.action')}</TableHead>
                              <TableHead className="hidden md:table-cell">{t('orgSettings.audit.col.resource')}</TableHead>
                              <TableHead>{t('orgSettings.audit.col.who')}</TableHead>
                              <TableHead className="hidden lg:table-cell">{t('orgSettings.audit.col.ip')}</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {auditEvents.map((event) => (
                              <TableRow key={event.id}>
                                <TableCell className="pl-4 text-slate-500 text-sm whitespace-nowrap" title={event.createdAt}>
                                  {relativeTime(event.createdAt, t, formatRelative)}
                                </TableCell>
                                <TableCell className="font-mono text-xs text-slate-800 break-all">
                                  {event.action}
                                </TableCell>
                                <TableCell className="hidden md:table-cell text-sm text-slate-500">
                                  {event.resourceType}
                                  {event.resourceId ? ` · ${event.resourceId}` : ''}
                                </TableCell>
                                <TableCell className="text-sm text-slate-700">
                                  {memberName(event.userId)}
                                </TableCell>
                                <TableCell className="hidden lg:table-cell text-sm text-slate-400">
                                  {event.ipAddress ?? '—'}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </div>
                      {auditPagination && auditPagination.totalPages > 1 && (
                        <div className="flex items-center justify-between text-sm text-slate-500">
                          <span>
                            {t('orgSettings.audit.page', { page: auditPagination.page, total: auditPagination.totalPages, events: auditPagination.total })}
                          </span>
                          <div className="flex gap-2">
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={auditLoading || auditPagination.page <= 1}
                              onClick={() => loadAudit(auditPage - 1)}
                              aria-label={t('orgSettings.audit.prev')}
                            >
                              <ChevronLeft className="h-4 w-4" />
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={auditLoading || auditPagination.page >= auditPagination.totalPages}
                              onClick={() => loadAudit(auditPage + 1)}
                              aria-label={t('orgSettings.audit.next')}
                            >
                              <ChevronRight className="h-4 w-4" />
                            </Button>
                          </div>
                        </div>
                      )}
                    </>
                  ) : null}
                </CardContent>
              </Card>
            </TabsContent>
          )}

          {/* General Tab */}
          <TabsContent value="general" className="mt-6">
            <Card>
              <CardHeader>
                <CardTitle className="text-lg">{t('orgSettings.general.title')}</CardTitle>
                <CardDescription>
                  {t('orgSettings.general.help')}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-6">
                <div className="space-y-2">
                  <Label htmlFor="org-name">{t('orgSettings.general.name')}</Label>
                  <Input
                    id="org-name"
                    value={orgName}
                    onChange={(e) => setOrgName(e.target.value)}
                    placeholder={t('orgSettings.general.namePlaceholder')}
                  />
                </div>

                <div className="space-y-2">
                  <Label>{t('orgSettings.general.slug')}</Label>
                  <div className="flex gap-2">
                    <Input
                      value={org?.slug ?? ''}
                      readOnly
                      className="bg-slate-50 text-slate-600 cursor-not-allowed"
                    />
                    <Button
                      variant="outline"
                      size="icon"
                      className="shrink-0"
                      onClick={handleCopySlug}
                    >
                      {copiedSlug ? (
                        <Check className="h-4 w-4 text-emerald-600" />
                      ) : (
                        <Copy className="h-4 w-4" />
                      )}
                    </Button>
                  </div>
                  <p className="text-xs text-slate-500">
                    {t('orgSettings.general.slugHelp')}
                  </p>
                </div>

                <Separator />

                <div className="space-y-3">
                  <Label>{t('orgSettings.general.plan')}</Label>
                  <div className="flex gap-3">
                    {(['free', 'pro', 'enterprise'] as const).map((plan) => (
                      <Badge
                        key={plan}
                        variant={org?.plan === plan ? 'default' : 'outline'}
                        className={
                          org?.plan === plan
                            ? 'bg-emerald-600 text-white hover:bg-emerald-700 border-emerald-600 px-4 py-1.5'
                            : 'px-4 py-1.5 text-slate-400 border-slate-200'
                        }
                      >
                        {t(`orgSettings.plan.${plan}`)}
                      </Badge>
                    ))}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {org?.plan !== 'pro' && org?.plan !== 'enterprise' && (
                      <Button variant="outline" size="sm" onClick={() => navigate('upgrade')}>{t('orgSettings.general.upgrade')}</Button>
                    )}
                    <Button variant="outline" size="sm" onClick={() => navigate('billing')} data-testid="open-billing">{t('orgSettings.general.billing')}</Button>
                  </div>
                </div>

                <div className="flex justify-end pt-2">
                  <Button
                    className="bg-emerald-600 hover:bg-emerald-700"
                    onClick={async () => {
                      setIsSavingOrg(true)
                      try {
                        await api.put(`/api/v1/organizations/${org?.id}`, { name: orgName })
                        toast.success(t('orgSettings.toast.saved'))
                      } catch (err) {
                        toast.error(err instanceof ApiClientError ? err.message : t('orgSettings.toast.saveFailed'))
                      } finally {
                        setIsSavingOrg(false)
                      }
                    }}
                    disabled={isSavingOrg}
                  >
                    {isSavingOrg ? t('orgSettings.general.saving') : t('orgSettings.general.save')}
                  </Button>
                </div>
              </CardContent>
            </Card>
            {org?.id && (
              <div className="mt-6">
                <AutomationPauseCard orgId={org.id} canManage={user?.role === 'owner' || user?.role === 'admin'} />
              </div>
            )}
            {org?.id && (
              <div className="mt-6">
                <AutoDiagnosisCard orgId={org.id} canManage={user?.role === 'owner' || user?.role === 'admin'} />
              </div>
            )}
            {org?.id && (
              <div className="mt-6">
                <ScimCard orgId={org.id} canManage={user?.role === 'owner' || user?.role === 'admin'} />
              </div>
            )}
          </TabsContent>

        </Tabs>

        {/* Revoke confirmation */}
        <Dialog open={!!revokeTarget} onOpenChange={(open) => !open && setRevokeTarget(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t('orgSettings.revokeDlg.title')}</DialogTitle>
              <DialogDescription>
                {t('orgSettings.revokeDlg.body', { email: revokeTarget?.email ?? '' })}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setRevokeTarget(null)}>
                {t('common.cancel')}
              </Button>
              <Button
                variant="destructive"
                onClick={handleRevokeInvite}
                disabled={inviteActionId !== null}
                data-testid="confirm-revoke"
              >
                {t('orgSettings.revokeDlg.confirm')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Show-once invite link (provider could not email the address again) */}
        <Dialog open={!!inviteLinkShown} onOpenChange={(open) => !open && setInviteLinkShown(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t('orgSettings.linkDlg.title', { email: inviteLinkShown?.email ?? '' })}</DialogTitle>
              <DialogDescription>
                {t('orgSettings.linkDlg.body')}
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              <Input readOnly value={inviteLinkShown?.link ?? ''} className="text-xs text-slate-600" />
            </div>
            <DialogFooter>
              <Button
                className="bg-emerald-600 hover:bg-emerald-700"
                onClick={() => {
                  if (inviteLinkShown) {
                    navigator.clipboard?.writeText(inviteLinkShown.link)
                    setCopiedLink(true)
                    toast.success(t('orgSettings.toast.linkCopied'))
                    setTimeout(() => setCopiedLink(false), 2000)
                  }
                }}
                data-testid="copy-invite-link"
              >
                {copiedLink ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                {copiedLink ? t('orgSettings.linkDlg.copied') : t('orgSettings.linkDlg.copy')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </motion.div>
    </div>
  )
}
