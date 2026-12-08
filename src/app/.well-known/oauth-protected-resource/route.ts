import { NextResponse } from 'next/server'
import { appBaseUrl, protectedResourceMetadata } from '@/services/mcp-oauth-metadata'

export function GET(req: Request) {
  return NextResponse.json(protectedResourceMetadata(appBaseUrl(req.url)), { headers: { 'Cache-Control': 'public, max-age=300' } })
}
