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
} from 'lucide-react'
import { useAppStore } from '@/lib/store'
import { api, ApiClientError } from '@/lib/api-client'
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
}

export default function OrgSettingsPage() {
  const { org, members, navigate } = useAppStore()
  const [inviteEmail, setInviteEmail] = useState('')
  const [inviteRole, setInviteRole] = useState('member')
  const [inviteOpen, setInviteOpen] = useState(false)
  const [copiedSlug, setCopiedSlug] = useState(false)
  const [isInviting, setIsInviting] = useState(false)
  const [orgName, setOrgName] = useState(org?.name ?? '')
  const [isSavingOrg, setIsSavingOrg] = useState(false)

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
        <Tabs defaultValue="members">
          <TabsList className="w-full justify-start rounded-lg bg-white p-1 shadow-sm border border-slate-200">
            <TabsTrigger
              value="members"
              className="data-[state=active]:bg-emerald-50 data-[state=active]:text-emerald-700 data-[state=active]:shadow-sm gap-2"
            >
              <Users className="h-4 w-4" />
              Members
            </TabsTrigger>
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
                    {members.length} member{members.length !== 1 ? 's' : ''} in your organization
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
                      {members.map((member) => (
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
                            <Badge
                              variant="outline"
                              className={roleBadgeClass[member.role]}
                            >
                              {member.role.charAt(0).toUpperCase() + member.role.slice(1)}
                            </Badge>
                          </TableCell>
                          <TableCell className="hidden md:table-cell text-slate-500 text-sm">
                            {relativeTime(member.lastSeenAt)}
                          </TableCell>
                          <TableCell>
                            {member.role !== 'owner' && member.status === 'active' && member.userId && (
                              <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                  <Button variant="ghost" size="icon" className="h-8 w-8">
                                    <MoreHorizontal className="h-4 w-4" />
                                  </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end">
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
          </TabsContent>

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
          </TabsContent>

        </Tabs>
      </motion.div>
    </div>
  )
}
