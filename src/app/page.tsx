import { redirect } from 'next/navigation'

// The public site replaces this in the next commit. Until then, / opens the app, and the old return
// addresses that pointed at / (billing, MCP sign-in, shared workflow links) keep working.
export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === 'string') query.set(key, value)
  }
  redirect(query.size > 0 ? `/app?${query.toString()}` : '/app')
}
