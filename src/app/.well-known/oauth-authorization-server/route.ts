import { NextResponse } from 'next/server'
import { appBaseUrl, authorizationServerMetadata } from '@/services/mcp-oauth-metadata'

export function GET(req: Request) {
  return NextResponse.json(authorizationServerMetadata(appBaseUrl(req.url)), { headers: { 'Cache-Control': 'public, max-age=300' } })
}
