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

function relativeTime(dateStr: string | null): string {
  if (!dateStr) return 'Never'
  const now = Date.now()
  const diff = now - new Date(dateStr).getTime()
  const minutes = Math.floor(diff / 60000)
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d ago`
  return `${Math.floor(days / 30)}mo ago`
}

function expiryLabel(dateStr: string | null): string {
  if (!dateStr) return 'No expiry'
  const diff = new Date(dateStr).getTime() - Date.now()
  if (diff <= 0) return 'Expired'
  const days = Math.ceil(diff / 86_400_000)
  if (days <= 1) return 'Expires today'
  return `Expires in ${days}d`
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
      toast.success(`Invitation sent to ${inviteEmail}`)
      setInviteEmail('')
      setInviteRole('member')
      setInviteOpen(false)
      await useAppStore.getState().restoreSession()
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : 'Failed to send invitation')
    } finally {
      setIsInviting(false)
    }
  }

  const handleCopySlug = () => {
    if (org?.slug) {
      navigator.clipboard?.writeText(org.slug)
      setCopiedSlug(true)
      toast.success('Slug copied to clipboard')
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
        toast.success(`Invitation re-sent to ${invite.email}`)
      }
      await useAppStore.getState().restoreSession()
    } catch (err) {
      toast.error(err instanceof ApiClientError ? (err as ApiClientError).message : 'Failed to resend invitation')
    } finally {
      setInviteActionId(null)
    }
  }

  const handleRevokeInvite = async () => {
    if (!revokeTarget) return
    setInviteActionId(revokeTarget.id)
    try {
      await api.delete(`/api/v1/organizations/members/invites?inviteId=${revokeTarget.id}`)
      toast.success(`Invitation for ${revokeTarget.email} revoked`)
      await useAppStore.getState().restoreSession()
    } catch (err) {
      toast.error(err instanceof ApiClientError ? (err as ApiClientError).message : 'Failed to revoke invitation')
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
        toast.error('Failed to load the audit log')
      }
    } catch (err) {
      toast.error(err instanceof ApiClientError ? (err as ApiClientError).message : 'Failed to load the audit log')
    } finally {
      setAuditLoading(false)
    }
  }

  const memberName = (userId: string | null): string => {
    if (!userId) return 'System'
    const member = members.find((m) => m.userId === userId)
    return member ? member.displayName : 'Unknown user'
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
              Organization Settings
            </h1>
            <p className="text-sm text-slate-500">
              Manage your organization, members, and integrations.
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
              Members
            </TabsTrigger>
            {canReadAudit && (
              <TabsTrigger
                value="audit"
                className="data-[state=active]:bg-emerald-50 data-[state=active]:text-emerald-700 data-[state=active]:shadow-sm gap-2"
              >
                <ScrollText className="h-4 w-4" />
                Audit
              </TabsTrigger>
            )}
            <TabsTrigger
              value="general"
              className="data-[state=active]:bg-emerald-50 data-[state=active]:text-emerald-700 data-[state=active]:shadow-sm gap-2"
            >
              <Building2 className="h-4 w-4" />
              General
            </TabsTrigger>
          </TabsList>

          {/* Members Tab */}
          <TabsContent value="members" className="mt-6">
            <Card>
              <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-4">
                <div>
                  <CardTitle className="text-lg">Team Members</CardTitle>
                  <CardDescription>
                    {activeMembers.length} member{activeMembers.length !== 1 ? 's' : ''} in your organization
                  </CardDescription>
                </div>
                <Dialog open={inviteOpen} onOpenChange={setInviteOpen}>
                  <DialogTrigger asChild>
                    <Button className="gap-2 bg-emerald-600 hover:bg-emerald-700">
                      <UserPlus className="h-4 w-4" />
                      Invite Member
                    </Button>
                  </DialogTrigger>
                  <DialogContent>
                    <DialogHeader>
                      <DialogTitle>Invite a New Member</DialogTitle>
                      <DialogDescription>
                        Send an invitation to join your organization.
                      </DialogDescription>
                    </DialogHeader>
                    <div className="space-y-4 py-4">
                      <div className="space-y-2">
                        <Label htmlFor="invite-email">Email Address</Label>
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
                        <Label htmlFor="invite-role">Role</Label>
                        <Select value={inviteRole} onValueChange={setInviteRole}>
                          <SelectTrigger id="invite-role">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="member">Member</SelectItem>
                            <SelectItem value="admin">Admin</SelectItem>
                            <SelectItem value="viewer">Viewer (read-only)</SelectItem>
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                    <DialogFooter>
                      <Button variant="outline" onClick={() => setInviteOpen(false)}>
                        Cancel
                      </Button>
                      <Button
                        className="bg-emerald-600 hover:bg-emerald-700"
                        onClick={handleInvite}
                        disabled={!inviteEmail || isInviting}
                      >
                        Send Invitation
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
                        <TableHead className="pl-6">Member</TableHead>
                        <TableHead>Role</TableHead>
                        <TableHead className="hidden md:table-cell">Last Seen</TableHead>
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
                                {member.role.charAt(0).toUpperCase() + member.role.slice(1)}
                              </Badge>
                              {member.status === 'suspended' && (
                                <Badge variant="outline" className="bg-rose-100 text-rose-700 border-rose-200">
                                  Suspended
                                </Badge>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className="hidden md:table-cell text-slate-500 text-sm">
                            {relativeTime(member.lastSeenAt)}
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
                                          toast.success(`${member.displayName} has been reactivated`)
                                          await useAppStore.getState().restoreSession()
                                        } catch (err) {
                                          toast.error(err instanceof ApiClientError ? (err as ApiClientError).message : 'Failed to reactivate member')
                                        }
                                      }}
                                    >
                                      <Shield className="mr-2 h-4 w-4" />
                                      Reactivate
                                    </DropdownMenuItem>
                                  ) : (
                                    <>
                                      <DropdownMenuItem
                                        onClick={async () => {
                                          try {
                                            await api.patch('/api/v1/organizations/members', { userId: member.userId, role: 'admin' })
                                            toast.success(`${member.displayName} is now an admin`)
                                            await useAppStore.getState().restoreSession()
                                          } catch (err) {
                                            toast.error(err instanceof ApiClientError ? (err as ApiClientError).message : 'Failed to change role')
                                          }
                                        }}
                                      >
                                        <Shield className="mr-2 h-4 w-4" />
                                        Set as Admin
                                      </DropdownMenuItem>
                                      <DropdownMenuItem
                                        onClick={async () => {
                                          try {
                                            await api.patch('/api/v1/organizations/members', { userId: member.userId, role: 'member' })
                                            toast.success(`${member.displayName} is now a member`)
                                            await useAppStore.getState().restoreSession()
                                          } catch (err) {
                                            toast.error(err instanceof ApiClientError ? (err as ApiClientError).message : 'Failed to change role')
                                          }
                                        }}
                                      >
                                        <Shield className="mr-2 h-4 w-4" />
                                        Set as Member
                                      </DropdownMenuItem>
                                      <DropdownMenuItem
                                        onClick={async () => {
                                          try {
                                            await api.patch('/api/v1/organizations/members', { userId: member.userId, role: 'viewer' })
                                            toast.success(`${member.displayName} is now a viewer (read-only)`)
                                            await useAppStore.getState().restoreSession()
                                          } catch (err) {
                                            toast.error(err instanceof ApiClientError ? (err as ApiClientError).message : 'Failed to change role')
                                          }
                                        }}
                                      >
                                        <Shield className="mr-2 h-4 w-4" />
                                        Set as Viewer (read-only)
                                      </DropdownMenuItem>
                                      <DropdownMenuItem
                                        className="text-rose-600 focus:text-rose-600"
                                        onClick={async () => {
                                          try {
                                            await api.post('/api/v1/organizations/members/status', { userId: member.userId, action: 'suspend' })
                                            toast.success(`${member.displayName} has been suspended`)
                                            await useAppStore.getState().restoreSession()
                                          } catch (err) {
                                            toast.error(err instanceof ApiClientError ? (err as ApiClientError).message : 'Failed to suspend member')
                                          }
                                        }}
                                      >
                                        <Clock className="mr-2 h-4 w-4" />
                                        Suspend
                                      </DropdownMenuItem>
                                    </>
                                  )}
                                  <DropdownMenuItem
                                    className="text-rose-600 focus:text-rose-600"
                                    onClick={async () => {
                                      try {
                                        await api.delete(`/api/v1/organizations/members?userId=${member.userId}`)
                                        toast.success(`${member.displayName} has been removed`)
                                        await useAppStore.getState().restoreSession()
                                      } catch (err) {
                                        toast.error(err instanceof ApiClientError ? (err as ApiClientError).message : 'Failed to remove member')
                                      }
                                    }}
                                  >
                                    <Trash2 className="mr-2 h-4 w-4" />
                                    Remove Member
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
                  <CardTitle className="text-lg">Pending Invitations</CardTitle>
                  <CardDescription>
                    {pendingInvites.length} invitation{pendingInvites.length !== 1 ? 's' : ''} awaiting signup. Invitations expire 14 days after they are sent.
                  </CardDescription>
                </CardHeader>
                <Separator />
                <CardContent className="p-0">
                  <div className="max-h-64 overflow-y-auto">
                    <Table>
                      <TableHeader>
                        <TableRow className="hover:bg-transparent">
                          <TableHead className="pl-6">Email</TableHead>
                          <TableHead>Role</TableHead>
                          <TableHead className="hidden md:table-cell">Status</TableHead>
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
                                {invite.role.charAt(0).toUpperCase() + invite.role.slice(1)}
                              </Badge>
                            </TableCell>
                            <TableCell className="hidden md:table-cell text-sm text-slate-500">
                              <span className={expiryLabel(invite.expiresAt) === 'Expired' ? 'text-rose-600 font-medium' : undefined}>
                                {expiryLabel(invite.expiresAt)}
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
                                  Resend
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
                                  Revoke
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
                  <CardTitle className="text-lg">Audit Log</CardTitle>
                  <CardDescription>
                    Who changed what, when — including sign-ins, member changes and API activity. Newest first.
                  </CardDescription>
                </CardHeader>
                <Separator />
                <CardContent className="pt-4 space-y-4">
                  <div className="grid gap-2 md:grid-cols-6" data-testid="audit-filters">
                    <Input
                      placeholder="Action (prefix)"
                      value={auditFilters.action}
                      onChange={(e) => setAuditFilters({ ...auditFilters, action: e.target.value })}
                      onKeyDown={(e) => e.key === 'Enter' && loadAudit(1)}
                      aria-label="Filter by action"
                    />
                    <Select value={auditFilters.userId} onValueChange={(value) => setAuditFilters({ ...auditFilters, userId: value })}>
                      <SelectTrigger aria-label="Filter by member">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="any">Anyone</SelectItem>
                        {members.filter((m) => m.userId).map((m) => (
                          <SelectItem key={m.id} value={m.userId!}>{m.displayName}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Input
                      placeholder="Resource type"
                      value={auditFilters.resourceType}
                      onChange={(e) => setAuditFilters({ ...auditFilters, resourceType: e.target.value })}
                      onKeyDown={(e) => e.key === 'Enter' && loadAudit(1)}
                      aria-label="Filter by resource type"
                    />
                    <Input
                      type="date"
                      value={auditFilters.from}
                      onChange={(e) => setAuditFilters({ ...auditFilters, from: e.target.value })}
                      aria-label="From date"
                    />
                    <Input
                      type="date"
                      value={auditFilters.to}
                      onChange={(e) => setAuditFilters({ ...auditFilters, to: e.target.value })}
                      aria-label="To date"
                    />
                    <div className="flex gap-2">
                      <Button variant="outline" size="sm" className="flex-1" onClick={() => loadAudit(1)} disabled={auditLoading} data-testid="audit-apply">
                        Apply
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
                        Reset
                      </Button>
                    </div>
                  </div>

                  {auditLoading && auditEvents === null ? (
                    <div className="flex items-center justify-center py-10 text-sm text-slate-500">
                      Loading audit log...
                    </div>
                  ) : auditEvents !== null && auditEvents.length === 0 ? (
                    <div className="py-10 text-center text-sm text-slate-500">
                      No audit events match these filters.
                    </div>
                  ) : auditEvents !== null ? (
                    <>
                      <div className="max-h-96 overflow-y-auto rounded-lg border border-slate-200">
                        <Table>
                          <TableHeader>
                            <TableRow className="hover:bg-transparent">
                              <TableHead className="pl-4">When</TableHead>
                              <TableHead>Action</TableHead>
                              <TableHead className="hidden md:table-cell">Resource</TableHead>
                              <TableHead>Who</TableHead>
                              <TableHead className="hidden lg:table-cell">IP</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {auditEvents.map((event) => (
                              <TableRow key={event.id}>
                                <TableCell className="pl-4 text-slate-500 text-sm whitespace-nowrap" title={event.createdAt}>
                                  {relativeTime(event.createdAt)}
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
                            Page {auditPagination.page} of {auditPagination.totalPages} · {auditPagination.total} events
                          </span>
                          <div className="flex gap-2">
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={auditLoading || auditPagination.page <= 1}
                              onClick={() => loadAudit(auditPage - 1)}
                              aria-label="Previous page"
                            >
                              <ChevronLeft className="h-4 w-4" />
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={auditLoading || auditPagination.page >= auditPagination.totalPages}
                              onClick={() => loadAudit(auditPage + 1)}
                              aria-label="Next page"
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
                <CardTitle className="text-lg">General Settings</CardTitle>
                <CardDescription>
                  Manage your organization name and plan details.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-6">
                <div className="space-y-2">
                  <Label htmlFor="org-name">Organization Name</Label>
                  <Input
                    id="org-name"
                    value={orgName}
                    onChange={(e) => setOrgName(e.target.value)}
                    placeholder="Organization name"
                  />
                </div>

                <div className="space-y-2">
                  <Label>Organization Slug</Label>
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
                    Used in URLs and API endpoints. Contact support to change.
                  </p>
                </div>

                <Separator />

                <div className="space-y-3">
                  <Label>Current Plan</Label>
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
                        {plan.charAt(0).toUpperCase() + plan.slice(1)}
                      </Badge>
                    ))}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {org?.plan !== 'pro' && org?.plan !== 'enterprise' && (
                      <Button variant="outline" size="sm" onClick={() => navigate('upgrade')}>See upgrade options</Button>
                    )}
                    <Button variant="outline" size="sm" onClick={() => navigate('billing')} data-testid="open-billing">Plans and billing</Button>
                  </div>
                </div>

                <div className="flex justify-end pt-2">
                  <Button
                    className="bg-emerald-600 hover:bg-emerald-700"
                    onClick={async () => {
                      setIsSavingOrg(true)
                      try {
                        await api.put(`/api/v1/organizations/${org?.id}`, { name: orgName })
                        toast.success('Settings saved successfully')
                      } catch (err) {
                        toast.error(err instanceof ApiClientError ? err.message : 'Failed to save settings')
                      } finally {
                        setIsSavingOrg(false)
                      }
                    }}
                    disabled={isSavingOrg}
                  >
                    {isSavingOrg ? 'Saving...' : 'Save Changes'}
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
              <DialogTitle>Revoke invitation</DialogTitle>
              <DialogDescription>
                The invitation for {revokeTarget?.email} will be withdrawn and can no longer be used to join. You can send a new one any time.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setRevokeTarget(null)}>
                Cancel
              </Button>
              <Button
                variant="destructive"
                onClick={handleRevokeInvite}
                disabled={inviteActionId !== null}
                data-testid="confirm-revoke"
              >
                Revoke Invitation
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {/* Show-once invite link (provider could not email the address again) */}
        <Dialog open={!!inviteLinkShown} onOpenChange={(open) => !open && setInviteLinkShown(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Invite link for {inviteLinkShown?.email}</DialogTitle>
              <DialogDescription>
                The invitation email could not be sent again because this address already has an account. Copy this one-time signup link and share it with them directly — it will not be shown again.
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
                    toast.success('Invite link copied to clipboard')
                    setTimeout(() => setCopiedLink(false), 2000)
                  }
                }}
                data-testid="copy-invite-link"
              >
                {copiedLink ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                {copiedLink ? 'Copied' : 'Copy link'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </motion.div>
    </div>
  )
}
