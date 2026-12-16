import { limitByIp, oauthErrorResponse, oauthJson, readOAuthBody } from '@/services/mcp-oauth-http'
import { mcpOAuthServer } from '@/services/mcp-oauth-server'

// Open on purpose: assistants register themselves before anyone has signed in. A registration
// grants nothing. A person still has to approve the app by name on the consent page.
export async function POST(req: Request) {
  const limited = await limitByIp(req, 'mcp-oauth-register', 20)
  if (limited) return limited
  // Registrations are stored for good, so one address also gets a daily allowance.
  const daily = await limitByIp(req, 'mcp-oauth-register-day', 100, 24 * 60 * 60_000)
  if (daily) return daily
  try {
    return oauthJson(await mcpOAuthServer.registerClient(await readOAuthBody(req)), 201)
  } catch (err) {
    return oauthErrorResponse(err)
  }
}
