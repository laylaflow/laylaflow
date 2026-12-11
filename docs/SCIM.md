# SCIM user provisioning

Lets an identity provider (Okta, Microsoft Entra ID, OneLogin, JumpCloud...) add and remove people in one LaylaFlow organization.

**Set up:** Settings → Organization → User provisioning → Create token. Copy the token (shown once). In your provider choose "SCIM 2.0",
use the Base URL shown (`https://<your app>/api/scim/v2`), "HTTP header / bearer token" authentication, and enable Create, Deactivate and Update users.

## What it does
| Provider action | Result in LaylaFlow |
|---|---|
| Assign a user to the app | Member invitation is created, as a plain `member`. The person signs in by e-mail link or their login method. |
| Unassign / deactivate (`active: false`) | Member is **suspended**: no access, work kept, reversible. A pending invitation is withdrawn. |
| Reactivate (`active: true`) | Suspended member is active again. |
| Delete | Member is removed. |
| Look up by `userName eq "a@b.com"` | Returns the member (this is how providers match existing people). |

## Rules that cannot be bypassed
- SCIM only ever manages `member` accounts. Owners and admins can be read, never changed or removed through SCIM, so a stolen provider token cannot lock out or demote administrators. Roles are set in LaylaFlow.
- New users are always `member`. There is no role attribute.
- The token acts as the owner/admin who created it and **stops working if that person loses the role** or leaves. Recreate it from another admin.
- One active token per organization. Creating a new one revokes the old one immediately.
- The seat limit of your plan applies; the provider gets a 403 when it is reached.
- Token is stored only as a SHA-256 digest. 300 requests/minute per token. Bodies over 64 KB are refused. Every create, suspend, reactivate and remove is written to the audit log (`member.scim_*`).

## Supported
Users: GET (list, `userName eq` / `emails.value eq` filter, `startIndex`/`count`), GET one, POST, PUT (only `active` can change), PATCH (`active`; other attributes accepted and ignored), DELETE. ServiceProviderConfig, ResourceTypes, Schemas.

## Not supported (honest limits)
- **Groups** (`/Groups`) and group-to-role mapping: roles are managed in LaylaFlow.
- Bulk, sorting, ETag, complex filters (`and`/`or`/`co`/`sw`), changing the e-mail address, storing names or other profile attributes.
- A user who already belongs to another LaylaFlow organization cannot be added (an account belongs to one organization). The provider sees a generic 409.
- Not yet verified against a real Okta or Entra tenant. It is tested against the RFC 7644 behaviours providers use (including Entra's capitalised operations and string booleans) with an in-memory store; a first real sync should be done with a small test group.
- SAML/OIDC single sign-on is separate and not part of this; sign-in remains e-mail link/OAuth. SSO needs the Supabase Pro plan's SSO feature.
