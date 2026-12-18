import { createHandlers, ok, created, badRequest, forbidden, notFound, serverError } from '@/lib/api-handler'
import { tryGetSessionContext } from '@/lib/api-handler'
import { supabaseAdmin } from '@/lib/db'
import { isPlatformOperator } from '@/lib/operator'
import { writeAuditLog } from '@/services/audit-log'
import { readBoundedRequestJson } from '@/services/http-utils'\nimport { sanitizeSearchTerm } from '@/lib/postgrest-search'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'

const SELECT = 'id,slug,title,category,summary,content_md,status,source_urls,reviewed_at,reviewed_by,created_by,updated_by,published_at,created_at,updated_at'
const ArticleSchema = z.object({
  slug: z.string().trim().min(3).max(120).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  title: z.string().trim().min(3).max(180),
  category: z.string().trim().min(2).max(80),
  summary: z.string().max(500).default(''),
  content_md: z.string().min(1).max(100_000),
  status: z.enum(['draft','published','archived']).default('draft'),
  source_urls: z.array(z.string().url().max(2048)).max(20).default([]),
})

async function operatorContext(req: NextRequest) {
  const ctx = await tryGetSessionContext(req)
  if (!ctx || !isPlatformOperator(ctx.email)) return null
  if (ctx.role !== 'owner' && ctx.role !== 'admin') return null
  return ctx
}

/** Public callers see published articles only. Named platform operators can list drafts too. */
export async function GET(req: NextRequest) {
  try {
    const ctx = await operatorContext(req)
    const url = new URL(req.url)
    let query = supabaseAdmin.from('product_docs_articles').select(SELECT).order('updated_at',{ascending:false}).limit(500)
    if (!ctx || url.searchParams.get('published') === 'true') query = query.eq('status','published')
    const category = url.searchParams.get('category')
    if (category) query = query.eq('category',category)
    const search = sanitizeSearchTerm(url.searchParams.get('q')?.trim().slice(0,100) ?? '')
    if (search) query = query.or(`title.ilike.%${search}%,summary.ilike.%${search}%,content_md.ilike.%${search}%`)
    const {data,error}=await query
    if(error) return NextResponse.json({success:false,error:'Could not load documentation articles'},{status:500})
    return NextResponse.json({success:true,data:data??[]})
  } catch { return NextResponse.json({success:false,error:'Documentation service unavailable'},{status:503}) }
}

export const { POST, PATCH } = createHandlers({
  async POST(req,ctx) {
    if(!isPlatformOperator(ctx.email)) return notFound()
    if(ctx.role!=='owner'&&ctx.role!=='admin') return forbidden('Organization owner/admin role required')
    let raw:unknown
    try{raw=await readBoundedRequestJson(req,120*1024)}catch{return badRequest('Invalid or oversized JSON body')}
    const parsed=ArticleSchema.safeParse(raw)
    if(!parsed.success)return badRequest(parsed.error.issues.map(i=>i.message).join('; '))
    const article=parsed.data
    const now=new Date().toISOString()
    const {data,error}=await supabaseAdmin.from('product_docs_articles').insert({...article,created_by:ctx.userId,updated_by:ctx.userId,published_at:article.status==='published'?now:null,reviewed_at:article.status==='published'?now:null,reviewed_by:article.status==='published'?ctx.userId:null}).select(SELECT).single()
    if(error){if(error.code==='23505')return badRequest('An article with this slug already exists');return serverError('Could not create documentation article')}
    await writeAuditLog({orgId:ctx.orgId,userId:ctx.userId,action:'product_docs.article_created',resourceType:'product_docs_article',resourceId:data.id,metadata:{slug:data.slug,status:data.status,category:data.category}})
    return created(data)
  },
  async PATCH(req,ctx) {
    if(!isPlatformOperator(ctx.email))return notFound()
    if(ctx.role!=='owner'&&ctx.role!=='admin')return forbidden('Organization owner/admin role required')
    let raw:unknown
    try{raw=await readBoundedRequestJson(req,120*1024)}catch{return badRequest('Invalid or oversized JSON body')}
    const body=z.object({id:z.string().uuid(),article:ArticleSchema}).safeParse(raw)
    if(!body.success)return badRequest(body.error.issues.map(i=>i.message).join('; '))
    const {id,article}=body.data
    const now=new Date().toISOString()
    const {data,error}=await supabaseAdmin.from('product_docs_articles').update({...article,updated_by:ctx.userId,updated_at:now,published_at:article.status==='published'?now:null,reviewed_at:article.status==='published'?now:null,reviewed_by:article.status==='published'?ctx.userId:null}).eq('id',id).select(SELECT).maybeSingle()
    if(error)return serverError('Could not update documentation article')
    if(!data)return badRequest('Article not found')
    await writeAuditLog({orgId:ctx.orgId,userId:ctx.userId,action:'product_docs.article_updated',resourceType:'product_docs_article',resourceId:id,metadata:{slug:data.slug,status:data.status,category:data.category}})
    return ok(data)
  },
})
