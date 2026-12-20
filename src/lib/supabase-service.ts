import { createAuthClient, supabase, supabaseAdmin, TABLES } from './db'
import type { OrgMember } from './types'

/**
 * Escape LIKE pattern metacharacters for .ilike() lookups. Postgres treats
 * `%`, `_` and `\` as wildcards/escapes inside an ILIKE pattern, so a raw
 * user-supplied value (e.g. an email containing `_` or `%`) broadens the
 * match beyond the intended row. PostgREST's default LIKE escape character
 * is the backslash, so prefixing each metacharacter with `\` pins the
 * lookup to an exact case-insensitive match.
 */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`)
}

// ─── Auth ────────────────────────────────────────────────

export async function signInWithEmail(email: string, password: string) {
  const { data, error } = await createAuthClient().auth.signInWithPassword({ email, password })
  if (error) throw error
  return data
}

export async function signUp(email: string, password: string, orgName: string) {
  const { data, error } = await createAuthClient().auth.signUp({
    email,
    password,
    options: {
      data: { org_name: orgName },
      // The confirmation email lands on the callback page, which signs the person in.
      ...(process.env.NEXT_PUBLIC_APP_URL ? { emailRedirectTo: `${process.env.NEXT_PUBLIC_APP_URL}/auth/callback` } : {}),
    },
  })
  if (error) throw error
  return data
}

export async function signOut() {
  const { error } = await supabase.auth.signOut()
  if (error) throw error
}

// ─── Profiles & Org ──────────────────────────────────────

export async function getUserProfile(userId: string) {
  const { data, error } = await supabaseAdmin
    .from(TABLES.profiles)
    .select('id, email, display_name, avatar_url, org_id, role')
    .eq('id', userId)
    .maybeSingle()
  if (error) throw error
  if (!data) throw new Error('User profile not found')
  return data as { id: string; email: string; display_name: string; avatar_url: string; org_id: string; role: string }
}

export async function getOrgMembersPage(orgId: string, page: number, pageSize: number) {
  const { data, error, count } = await supabaseAdmin
    .from(TABLES.organization_members)
    .select('id, org_id, user_id, email, role, status, created_at, updated_at, invited_by, expires_at', { count: 'exact' })
    .eq('org_id', orgId)
    .order('created_at', { ascending: true })
    .range((page - 1) * pageSize, page * pageSize - 1)
  if (error) throw error
  type MemberRow = {
    id: string
    user_id: string | null
    email: string | null
    role: string
    status: string
    expires_at: string | null
  }
  type ProfileRow = { id: string; email: string | null; display_name: string | null; avatar_url: string | null }
  const rows = (data || []) as unknown as MemberRow[]
  // organization_members.user_id points at auth.users, not profiles, so PostgREST cannot embed
  // profiles through it. Read the profiles in a second query keyed by user id instead.
  const userIds = [...new Set(rows.map(row => row.user_id).filter((id): id is string => !!id))]
  const profilesById = new Map<string, ProfileRow>()
  if (userIds.length > 0) {
    const { data: profileRows, error: profileError } = await supabaseAdmin
      .from(TABLES.profiles)
      .select('id, email, display_name, avatar_url')
      .in('id', userIds)
    if (profileError) throw profileError
    for (const row of (profileRows || []) as unknown as ProfileRow[]) profilesById.set(row.id, row)
  }
  const members: OrgMember[] = rows.map((member) => {
    const profile = member.user_id ? profilesById.get(member.user_id) : undefined
    const email = profile?.email || member.email || ''
    return {
      id: member.id,
      // The API's role-change and removal endpoints address members by the
      // auth user's uuid; the membership row id is NOT that id. Pending
      // invitations (status 'invited') have no user yet: userId is null.
      userId: member.user_id,
      email,
      displayName: profile?.display_name || email.split('@')[0] || 'Team member',
      avatarUrl: profile?.avatar_url || '',
      role: member.role as OrgMember['role'],
      status: (member.status as OrgMember['status']) || 'active',
      expiresAt: member.expires_at,
      lastSeenAt: null,
    }
  })
  return { data: members, total: count ?? 0 }
}

export async function updateUserRole(orgId: string, actorUserId: string, userId: string, role: 'owner' | 'admin' | 'member' | 'viewer') {
  const { data, error } = await supabaseAdmin.rpc('update_organization_member_role', {
    p_org_id: orgId,
    p_actor_user_id: actorUserId,
    p_user_id: userId,
    p_role: role,
  })
  // RPC failures arrive as plain PostgrestError objects; wrap them as real
  // Errors so the route's membership-safe message mapping can see the message.
  if (error) throw new Error(error.message)
  return data as OrgMember
}

export async function removeMember(orgId: string, actorUserId: string, userId: string) {
  const { error } = await supabaseAdmin.rpc('remove_organization_member', {
    p_org_id: orgId,
    p_actor_user_id: actorUserId,
    p_user_id: userId,
  })
  if (error) throw new Error(error.message)
}

export type MemberStatusAction = 'suspend' | 'reactivate'

export async function setMemberStatus(orgId: string, actorUserId: string, userId: string, action: MemberStatusAction) {
  const { data, error } = await supabaseAdmin.rpc('set_organization_member_status', {
    p_org_id: orgId,
    p_actor_user_id: actorUserId,
    p_user_id: userId,
    p_status: action === 'suspend' ? 'suspended' : 'active',
  })
  if (error) throw new Error(error.message)
  return data as OrgMember
}

/**
 * `maxMembers` is the member cap of the organization's plan, or null for no cap. The database counts seats and
 * applies the cap inside the same transaction as the invitation, so two invitations sent at once cannot both pass.
 */
export async function inviteMember(orgId: string, email: string, role: string, actorUserId: string, maxMembers: number | null = null) {
  const normalizedEmail = email.trim().toLowerCase()
  if (!['owner', 'admin', 'member', 'viewer'].includes(role)) throw new Error('Invalid member role')

  // Existing application user: the membership/profile transition is a single
  // database transaction. This removes the old insert-then-compensate pattern,
  // which could leave a member row without a matching profile update under a
  // concurrent failure.
  const { data: existingProfile, error: profileLookupError } = await supabaseAdmin
    .from(TABLES.profiles)
    .select('id, org_id')
    .ilike('email', escapeLike(normalizedEmail))
    .maybeSingle()
  if (profileLookupError) throw profileLookupError

  if (existingProfile) {
    const { data, error } = await supabaseAdmin.rpc('activate_existing_organization_member_within_limit', {
      p_org_id: orgId,
      p_user_id: existingProfile.id,
      p_email: normalizedEmail,
      p_role: role,
      p_actor_user_id: actorUserId,
      p_max_members: maxMembers,
    })
    if (error) throw new Error(error.message)
    return data as OrgMember
  }

  // New user: create the invitation through an actor-bound DB function so an
  // admin can never manufacture an owner invitation outside database policy.
  const { data, error } = await supabaseAdmin.rpc('create_organization_invitation_within_limit', {
    p_org_id: orgId,
    p_actor_user_id: actorUserId,
    p_email: normalizedEmail,
    p_role: role,
    p_max_members: maxMembers,
  })
  if (error || !data) throw error ? new Error(error.message) : new Error('Failed to create organization invitation')

  try {
    const { error: inviteError } = await supabaseAdmin.auth.admin.inviteUserByEmail(normalizedEmail, {
      data: { invited_org_id: orgId },
    })
    if (inviteError) throw inviteError
  } catch {
    // Keep the invitation row available for an explicit resend/recovery path.
    // Deleting the row here can race with auth bootstrap and create a dangling
    // invited user when the provider created the user before reporting delivery.
    throw new Error('Invitation email could not be sent')
  }

  // Supabase may have created the invited user synchronously, in which case the
  // auth trigger has already activated the membership. Re-read the row so the
  // API does not return stale `invited` state to the dashboard.
  const { data: current } = await supabaseAdmin
    .from(TABLES.organization_members)
    .select('id, org_id, user_id, email, role, status, created_at, updated_at, invited_by')
    .eq('id', data.id)
    .maybeSingle()
  return (current || data) as OrgMember
}

/** Result of resending a pending invitation. `inviteLink` is present only when
 * the provider refused a second email because the auth user already exists —
 * the admin gets the generated invite link to hand over instead (show once). */
export interface ResendInviteResult {
  resent: true
  inviteLink?: string
}

export async function resendInvite(orgId: string, inviteId: string, actorUserId: string): Promise<ResendInviteResult> {
  // The database function is the authority for who may touch the invitation;
  // it also re-arms the 14-day expiry clock (migration 0114).
  const { data: refreshed, error: refreshError } = await supabaseAdmin.rpc('refresh_organization_invitation', {
    p_org_id: orgId,
    p_actor_user_id: actorUserId,
    p_invite_id: inviteId,
  })
  if (refreshError) throw new Error(refreshError.message)
  const email = String((refreshed as { email?: string } | null)?.email || '')
  if (!email) throw new Error('Invitation not found')

  const { error: inviteError } = await supabaseAdmin.auth.admin.inviteUserByEmail(email, {
    data: { invited_org_id: orgId },
  })
  if (!inviteError) return { resent: true }

  // Supabase refuses a second invite to an email whose auth user already
  // exists (created by an earlier invite). Issue a fresh invite link instead
  // and hand it back to the admin: completing it runs the same signup flow,
  // whose auth bootstrap binds the pending invitation. The raw provider error
  // never reaches the client.
  const raw = `${inviteError.message || ''} ${inviteError.status ?? ''}`.toLowerCase()
  const userAlreadyExists = inviteError.status === 422 || raw.includes('already')
  if (!userAlreadyExists) throw new Error('Invitation email could not be sent')

  const { data: link, error: linkError } = await supabaseAdmin.auth.admin.generateLink({
    type: 'invite',
    email,
    options: { data: { invited_org_id: orgId } },
  })
  const actionLink = (link as { properties?: { action_link?: string } } | null)?.properties?.action_link
  if (linkError || !actionLink) throw new Error('Invitation email could not be sent')
  return { resent: true, inviteLink: actionLink }
}

export async function revokeInvite(orgId: string, inviteId: string, actorUserId: string) {
  // Only a pending, unclaimed invitation row is revocable, and only within
  // the caller's organization. Owner invitations are a privileged grant, so
  // only an owner may withdraw one (mirrors the other owner-role rules).
  const { data: actor, error: actorError } = await supabaseAdmin
    .from(TABLES.organization_members)
    .select('role')
    .eq('org_id', orgId)
    .eq('user_id', actorUserId)
    .eq('status', 'active')
    .maybeSingle()
  if (actorError) throw new Error('Failed to revoke invitation')
  if (!actor || !['owner', 'admin'].includes(String(actor.role))) {
    throw new Error('actor is not authorized')
  }

  const { data: row, error: loadError } = await supabaseAdmin
    .from(TABLES.organization_members)
    .select('id, email, role')
    .eq('id', inviteId)
    .eq('org_id', orgId)
    .eq('status', 'invited')
    .is('user_id', null)
    .maybeSingle()
  if (loadError) throw new Error('Failed to revoke invitation')
  if (!row) throw new Error('Invitation not found')
  if ((row.role as string) === 'owner' && (actor.role as string) !== 'owner') {
    throw new Error('Only the organization owner can revoke an owner invitation')
  }

  const { error } = await supabaseAdmin
    .from(TABLES.organization_members)
    .delete()
    .eq('id', inviteId)
    .eq('org_id', orgId)
    .eq('status', 'invited')
    .is('user_id', null)
  if (error) throw new Error('Failed to revoke invitation')
  return row
}

export async function updateUserProfile(userId: string, updates: Record<string, unknown>) {
  const { data, error } = await supabaseAdmin
    .from(TABLES.profiles)
    .update(updates)
    .eq('id', userId)
    .select('id, email, display_name, avatar_url, org_id, role')
    .single()
  if (error) throw error
  return data
}

