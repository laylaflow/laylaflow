'use client'

import { useCallback, useEffect, useState } from 'react'
import { api } from '@/lib/api-client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import { toast } from 'sonner'
import { useAppStore } from '@/lib/store'
import { usePlatformOperator } from '@/lib/use-platform-operator'
import { DocsMarkdown } from '@/components/docs/docs-markdown'
import { BookOpen, Loader2, Plus, Save, Search, Eye, FileText } from 'lucide-react'

type Article={id:string;slug:string;title:string;category:string;summary:string;content_md:string;status:'draft'|'published'|'archived';source_urls:string[];updated_at:string}
type Draft=Omit<Article,'id'|'updated_at'>
const EMPTY:Draft={slug:'',title:'',category:'Getting started',summary:'',content_md:'',status:'draft',source_urls:[]}
const COVERAGE=[
  {slug:'platform-overview',title:'Platform overview and first-time setup',category:'Getting started'},
  {slug:'workflow-canvas',title:'Canvas, node catalog and workflow authoring',category:'Workflow Canvas'},
  {slug:'trigger-types',title:'All trigger types and configuration',category:'Workflow Canvas'},
  {slug:'execution-reliability',title:'Execution history, retries and recovery',category:'Workflow Canvas'},
  {slug:'ai-agents-jarvis',title:'AI Agents and LayPilot task execution',category:'AI & LayPilot'},
  {slug:'mcp-servers-tools',title:'MCP server setup, grants and client connection',category:'MCP'},
  {slug:'virtual-office',title:'Virtual Office rooms, desks and collaboration',category:'Virtual Office'},
  {slug:'integrations-credentials',title:'Integrations, OAuth and credential setup',category:'Integrations'},
  {slug:'knowledge-rag',title:'Knowledge Base, ingestion and RAG',category:'AI & Knowledge'},
  {slug:'data-stores-variables',title:'Data Stores and organization variables',category:'Data & Execution'},
  {slug:'approvals-governance',title:'Approvals, agent policies and governance',category:'Security & policies'},
  {slug:'api-webhooks',title:'REST API, webhooks and API tokens',category:'Developers'},
  {slug:'pricing-billing',title:'Plans, pricing, usage limits and billing policy',category:'Pricing & billing'},
  {slug:'security-privacy',title:'Security, privacy, retention and terms',category:'Security & policies'},
  {slug:'git-sync',title:'Git Sync, versioning and deployment workflow',category:'Developers'},
  {slug:'templates-marketplace',title:'Templates, marketplace and installation',category:'Getting started'},
  {slug:'troubleshooting',title:'Troubleshooting, logs and diagnostics',category:'Troubleshooting'},
  {slug:'competitor-research',title:'Competitor programs, docs and comparison guides',category:'Competitor research'},
]

export default function ProductDocsManagementPage(){
  const user = useAppStore(s => s.user)
  const isOperator = usePlatformOperator(Boolean(user?.id))
  const [articles,setArticles]=useState<Article[]>([])
  const [draft,setDraft]=useState<Draft>(EMPTY)
  const [selected,setSelected]=useState<string|null>(null)
  const [sourceText,setSourceText]=useState('')
  const [query,setQuery]=useState('')
  const [loading,setLoading]=useState(true)
  const [saving,setSaving]=useState(false)
  const [previewMarkdown,setPreviewMarkdown]=useState(false)
  const [error,setError]=useState('')
  const load=useCallback(async()=>{setLoading(true);const res=await api.get<Article[]>('/api/v1/product-docs/articles');setLoading(false);if(res.success===false){setError(res.error);return}setArticles(res.data??[])},[])
  useEffect(()=>{void load()},[load])
  function edit(article:Article){setSelected(article.id);setDraft({slug:article.slug,title:article.title,category:article.category,summary:article.summary,content_md:article.content_md,status:article.status,source_urls:article.source_urls??[]});setSourceText((article.source_urls??[]).join('\n'))}
  function fresh(){setSelected(null);setDraft(EMPTY);setSourceText('')}
  function startTopic(topic:typeof COVERAGE[number]){setSelected(null);setDraft({...EMPTY,slug:topic.slug,title:topic.title,category:topic.category,summary:'',content_md:'# '+topic.title+'\\n\\n## What it is\\n\\n## Who can use it\\n\\n## Setup\\n\\n## Workflow and examples\\n\\n## Pricing, policy and limits\\n\\n## Troubleshooting\\n\\n## Official references\\n'});setSourceText('')}
  async function save(status?:Draft['status']){
    setSaving(true);setError('')
    const article={...draft,status:status??draft.status,source_urls:sourceText.split('\n').map(s=>s.trim()).filter(Boolean)}
    const res=selected?await api.patch('/api/v1/product-docs/articles',{id:selected,article}):await api.post('/api/v1/product-docs/articles',article)
    setSaving(false)
    if(res.success===false){setError(res.error);toast.error(res.error);return}
    toast.success(article.status==='published'?'Documentation article published':'Documentation article saved')
    await load()
    if(res.data&&typeof res.data==='object'&&'id'in res.data)edit(res.data as Article)
  }
  const filtered=articles.filter(a=>(a.title+' '+a.slug+' '+a.category).toLowerCase().includes(query.toLowerCase()))
  if (!isOperator || (user?.role !== 'owner' && user?.role !== 'admin')) return <div className="mx-auto max-w-2xl rounded-xl border p-8 text-center"><BookOpen className="mx-auto size-8 text-muted-foreground"/><h1 className="mt-3 text-lg font-semibold">Documentation editor access required</h1><p className="mt-2 text-sm text-muted-foreground">This workspace is limited to named LaylaFlow platform operators who are organization owners or admins.</p></div>
  return <div className="mx-auto max-w-7xl space-y-6">
    <header className="flex flex-wrap items-center gap-3"><div className="rounded-xl bg-violet-100 p-3 text-violet-700"><BookOpen className="size-6"/></div><div><h1 className="text-2xl font-bold">Documentation CMS</h1><p className="text-sm text-muted-foreground">Manage the public docs.laylaflow article library. Publishing is logged and updates the public portal.</p></div><Button className="ml-auto" onClick={fresh}><Plus className="mr-2 size-4"/>New article</Button></header>
    <section className="rounded-xl border bg-card p-5"><div className="flex items-center justify-between"><div><h2 className="font-semibold">Feature documentation coverage</h2><p className="text-sm text-muted-foreground">Track core product areas against a published article slug. Create missing guides from this inventory.</p></div><Badge>{COVERAGE.filter(t=>articles.some(a=>a.slug===t.slug&&a.status==='published')).length}/{COVERAGE.length} published</Badge></div><div className="mt-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">{COVERAGE.map(topic=>{const article=articles.find(a=>a.slug===topic.slug);return <div key={topic.slug} className="flex items-center gap-2 rounded-lg border p-3"><div className="min-w-0 flex-1"><p className="text-sm font-medium">{topic.title}</p><p className="text-xs text-muted-foreground">{topic.slug}</p></div><Badge variant="outline" className={article?.status==='published'?'border-emerald-200 bg-emerald-50 text-emerald-700':article?'border-amber-200 bg-amber-50 text-amber-700':'text-muted-foreground'}>{article?.status??'Missing'}</Badge><Button size="sm" variant="ghost" onClick={()=>article?edit(article):startTopic(topic)}>{article?'Edit':'Create'}</Button></div>})}</div></section>
    <div className="grid gap-6 lg:grid-cols-[300px_1fr]">
      <aside className="rounded-xl border bg-card p-3"><label className="flex items-center gap-2 rounded-lg border px-3 py-2"><Search className="size-4 text-muted-foreground"/><input className="min-w-0 flex-1 bg-transparent text-sm outline-none" value={query} onChange={e=>setQuery(e.target.value)} placeholder="Find articles"/></label><div className="mt-3 space-y-1">{loading&&<p className="p-3 text-sm text-muted-foreground"><Loader2 className="mr-2 inline size-4 animate-spin"/>Loading articles</p>}{filtered.map(a=><button key={a.id} onClick={()=>edit(a)} className={`w-full rounded-lg p-3 text-left hover:bg-muted ${selected===a.id?'bg-violet-50 ring-1 ring-violet-200':''}`}><span className="flex items-center gap-2 text-sm font-medium"><FileText className="size-4 shrink-0"/>{a.title}</span><span className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">{a.category}<Badge variant="outline">{a.status}</Badge></span></button>)}{!loading&&!filtered.length&&<p className="p-3 text-sm text-muted-foreground">No articles yet. Create the first documentation page.</p>}</div></aside>
      <section className="rounded-xl border bg-card p-5">
        <div className="mb-4 flex items-center justify-between"><h2 className="font-semibold">{selected?'Edit article':'Create article'}</h2><Button variant="outline" size="sm" onClick={()=>window.open('/docs','_blank')}><Eye className="mr-2 size-4"/>Preview portal</Button></div>
        {error&&<p role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700">{error}</p>}
        <div className="grid gap-4 sm:grid-cols-2"><label className="space-y-1 text-sm">Title<Input value={draft.title} onChange={e=>setDraft({...draft,title:e.target.value,slug:selected?draft.slug:e.target.value.toLowerCase().trim().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')})} placeholder="How to configure a workflow"/></label><label className="space-y-1 text-sm">Slug<Input value={draft.slug} onChange={e=>setDraft({...draft,slug:e.target.value})} placeholder="workflow-setup"/></label><label className="space-y-1 text-sm">Category<Input value={draft.category} onChange={e=>setDraft({...draft,category:e.target.value})} placeholder="Workflow Canvas"/></label><label className="space-y-1 text-sm">Summary<Input value={draft.summary} onChange={e=>setDraft({...draft,summary:e.target.value})} placeholder="Short overview for search and listing"/></label></div>
        <div className="mt-4 space-y-2"><div className="flex items-center justify-between"><label className="text-sm font-medium">Article content (Markdown)</label><Button type="button" variant="outline" size="sm" onClick={()=>setPreviewMarkdown(v=>!v)}>{previewMarkdown?"Edit Markdown":"Preview article"}</Button></div>{previewMarkdown?<div className="min-h-[320px] rounded-lg border p-4"><h1 className="mb-3 text-2xl font-bold">{draft.title||"Untitled documentation"}</h1><DocsMarkdown content={draft.content_md||"Write Markdown content to preview it here."}/></div>:<Textarea className="min-h-[320px] font-mono text-sm" value={draft.content_md} onChange={e=>setDraft({...draft,content_md:e.target.value})} placeholder="# Article title\n\nExplain feature, setup, workflow, pricing or policy. Include steps, examples, caveats and links."/>}</div>
        <label className="mt-4 block space-y-1 text-sm">Source URLs (one per line)<Textarea rows={3} value={sourceText} onChange={e=>setSourceText(e.target.value)} placeholder="https://official-product-docs.example/"/></label>
        <div className="mt-5 flex flex-wrap items-center gap-2"><Badge variant="outline">Current: {draft.status}</Badge><div className="ml-auto flex gap-2"><Button variant="outline" disabled={saving} onClick={()=>void save('draft')}><Save className="mr-2 size-4"/>Save draft</Button><Button disabled={saving} onClick={()=>void save('published')}>{saving?<Loader2 className="mr-2 size-4 animate-spin"/>:<BookOpen className="mr-2 size-4"/>}Publish article</Button></div></div>
      </section>
    </div>
  </div>
}
