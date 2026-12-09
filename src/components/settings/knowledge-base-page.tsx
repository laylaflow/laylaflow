'use client'

import { useState, useMemo, useEffect } from 'react'
import { motion, AnimatePresence } from 'framer-motion'
import {
  BookOpen,
  Upload,
  Trash2,
  FileText,
  File,
  Loader2,
  CheckCircle2,
  XCircle,
  Eye,
  Database,
  Inbox,
} from 'lucide-react'
import { useAppStore } from '@/lib/store'
import { toast } from 'sonner'
import { api } from '@/lib/api-client'

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Separator } from '@/components/ui/separator'
import { Progress } from '@/components/ui/progress'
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

function relativeTime(dateStr: string): string {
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

function getFileExtension(filename: string): string {
  return filename.split('.').pop()?.toLowerCase() ?? ''
}

function getFileIcon(ext: string) {
  switch (ext) {
    case 'pdf':
      return <FileText className="h-5 w-5 text-rose-500" />
    case 'md':
      return <FileText className="h-5 w-5 text-slate-500" />
    case 'txt':
      return <File className="h-5 w-5 text-slate-500" />
    case 'docx':
    case 'doc':
      return <FileText className="h-5 w-5 text-teal-500" />
    case 'sql':
      return <Database className="h-5 w-5 text-amber-500" />
    default:
      return <File className="h-5 w-5 text-slate-400" />
  }
}

function StatusIndicator({ status }: { status: string }) {
  switch (status) {
    case 'processing':
      return (
        <Badge
          variant="outline"
          className="border-amber-200 bg-amber-50 text-amber-700 gap-1.5"
        >
          <motion.span
            animate={{ rotate: 360 }}
            transition={{ duration: 1, repeat: Infinity, ease: 'linear' }}
          >
            <Loader2 className="h-3 w-3" />
          </motion.span>
          Processing
        </Badge>
      )
    case 'ready':
      return (
        <Badge
          variant="outline"
          className="border-emerald-200 bg-emerald-50 text-emerald-700 gap-1.5"
        >
          <CheckCircle2 className="h-3 w-3" />
          Ready
        </Badge>
      )
    case 'error':
      return (
        <Badge
          variant="outline"
          className="border-rose-200 bg-rose-50 text-rose-700 gap-1.5"
        >
          <XCircle className="h-3 w-3" />
          Error
        </Badge>
      )
    default:
      return null
  }
}

const container = {
  hidden: { opacity: 0 },
  show: {
    opacity: 1,
    transition: { staggerChildren: 0.06 },
  },
}

const item = {
  hidden: { opacity: 0, y: 10 },
  show: { opacity: 1, y: 0 },
}

const LARGE_PDF_MAX_BYTES = 100 * 1024 * 1024
const OCR_LANGUAGE_CHOICES: { code: string; label: string }[] = [
  { code: 'eng', label: 'English' }, { code: 'fra', label: 'French' }, { code: 'spa', label: 'Spanish' },
  { code: 'por', label: 'Portuguese' }, { code: 'ara', label: 'Arabic' },
]
const ACTIVE_STATES = ['uploading', 'queued', 'reading', 'embedding']

interface UploadAttempt {
  id: string; source_path: string; status: string; error: string | null; created_at: string
  pages_total?: number | null; pages_done?: number | null; parts_total?: number | null; parts_done?: number | null; warning?: string | null
}

/** One sentence and a percentage for a background upload, shown in the uploads card. */
function progressOf(row: UploadAttempt): { text: string; percent: number | null } {
  const pagesTotal = row.pages_total ?? 0, pagesDone = row.pages_done ?? 0
  switch (row.status) {
    case 'uploading': return { text: 'Waiting for the file to arrive', percent: null }
    case 'queued': return { text: 'Waiting to be read', percent: null }
    case 'reading': return { text: pagesTotal ? `Reading page ${Math.min(pagesDone + 1, pagesTotal)} of ${pagesTotal}` : 'Opening the file', percent: pagesTotal ? Math.round((pagesDone / pagesTotal) * 90) : null }
    case 'embedding': return { text: `Saving the text (part ${Math.min((row.parts_done ?? 0) + 1, row.parts_total ?? 1)} of ${row.parts_total ?? 1})`, percent: 90 + Math.round(((row.parts_done ?? 0) / Math.max(1, row.parts_total ?? 1)) * 10) }
    case 'processing': return { text: 'Still processing', percent: null }
    default: return { text: row.error ?? 'Failed', percent: null }
  }
}

/** Upload the file to the private link with progress. fetch cannot report upload progress, XHR can. */
function putWithProgress(url: string, file: File, onProgress: (percent: number) => void, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const body = new FormData()
    body.append('cacheControl', '3600')
    body.append('', file)
    xhr.open('PUT', url)
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100)) }
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error('The file could not be uploaded. Check your connection and try again')))
    xhr.onerror = () => reject(new Error('The file could not be uploaded. Check your connection and try again'))
    xhr.onabort = () => reject(new Error('Upload cancelled'))
    signal.addEventListener('abort', () => xhr.abort(), { once: true })
    xhr.send(body)
  })
}

async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

export default function KnowledgeBasePage() {
  const { knowledgeBaseItems, projects, credentials, fetchCredentials, uploadDocument, removeDocument, fetchKnowledgeBase } = useAppStore()
  const [uploadDialogOpen, setUploadDialogOpen] = useState(false)
  const [selectedProject, setSelectedProject] = useState('')
  const [selectedCredential, setSelectedCredential] = useState('')
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [tagInput, setTagInput] = useState('')
  const [isUploading, setIsUploading] = useState(false)
  const [languages, setLanguages] = useState<string[]>(['eng'])
  const [sendPercent, setSendPercent] = useState<number | null>(null)
  const [sendAbort, setSendAbort] = useState<AbortController | null>(null)
  const [chunkDialogOpen, setChunkDialogOpen] = useState(false)
  const [viewingDocId, setViewingDocId] = useState<string | null>(null)

  useEffect(() => { fetchKnowledgeBase() }, [fetchKnowledgeBase])

  useEffect(() => {
    setSelectedCredential('')
    if (selectedProject) void fetchCredentials(selectedProject)
  }, [selectedProject, fetchCredentials])

  const projectOpenAiCredentials = useMemo(
    () => credentials.filter((credential) => credential.projectId === selectedProject && credential.integrationId === 'openai' && credential.authType === 'api_key' && credential.isValid),
    [credentials, selectedProject],
  )

  useEffect(() => {
    if (projectOpenAiCredentials.length === 1) {
      const onlyCredential = projectOpenAiCredentials[0]
      if (onlyCredential) setSelectedCredential(onlyCredential.id)
    } else if (!projectOpenAiCredentials.some((credential) => credential.id === selectedCredential)) {
      setSelectedCredential('')
    }
  }, [projectOpenAiCredentials, selectedCredential])

  // Upload attempts that did not end in a stored document in the last week, so a failure is not lost with its toast.
  const [attempts, setAttempts] = useState<UploadAttempt[]>([])
  const [attemptsTick, setAttemptsTick] = useState(0)
  const hasActive = attempts.some((row) => ACTIVE_STATES.includes(row.status))
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const res = await api.get<UploadAttempt[]>('/api/v1/knowledge-base/ingestions?limit=20')
        if (cancelled || !res.success || !Array.isArray(res.data)) return
        const weekAgo = Date.now() - 7 * 86_400_000
        const rows = res.data.filter((row) => (row.status !== 'ready' || row.warning) && new Date(row.created_at).getTime() > weekAgo).slice(0, 6)
        const latest = res.data
        setAttempts((before) => {
          // A background upload that just finished: its documents now exist, so refresh the list.
          const finished = before.some((b) => ACTIVE_STATES.includes(b.status) && latest.some((r) => r.id === b.id && r.status === 'ready'))
          if (finished) void fetchKnowledgeBase()
          return rows
        })
      } catch { /* the history is a convenience; the page works without it */ }
    })()
    return () => { cancelled = true }
  }, [attemptsTick, fetchKnowledgeBase])
  // While something is being read in the background, keep its progress fresh.
  useEffect(() => {
    if (!hasActive) return
    const timer = setInterval(() => setAttemptsTick((n) => n + 1), 4000)
    return () => clearInterval(timer)
  }, [hasActive])

  const cancelBackground = async (id: string) => {
    try {
      await api.post(`/api/v1/knowledge-base/uploads/${id}/cancel`)
      toast.success('Upload cancelled')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not cancel the upload')
    }
    setAttemptsTick((n) => n + 1)
  }

  const items = useMemo(() => {
    // Deduplicate by id
    const seen = new Set<string>()
    return knowledgeBaseItems.filter((kb) => {
      if (seen.has(kb.id)) return false
      seen.add(kb.id)
      return true
    })
  }, [knowledgeBaseItems])

  const handleUpload = async () => {
    if (!selectedFile || !selectedProject) {
      toast.error('Please select a file and project')
      return
    }
    if (projectOpenAiCredentials.length > 1 && !selectedCredential) {
      toast.error('Select the OpenAI credential this project should use')
      return
    }
    setIsUploading(true)
    try {
      const tags = [...new Set(tagInput.split(',').map(tag => tag.trim().toLowerCase()).filter(Boolean))]
      if (tags.some(tag => !/^[a-z0-9][a-z0-9-]{0,63}$/.test(tag))) {
        toast.error('Tags must be lowercase letters, numbers, and hyphens')
        return
      }
      if (/\.pdf$/i.test(selectedFile.name)) {
        // Every PDF is read in the background, page by page, so size and scans are not a problem.
        if (selectedFile.size > LARGE_PDF_MAX_BYTES) {
          toast.error('This file is too large. The limit is 100 MB. Split it into smaller files')
          return
        }
        const started = await api.post<{ id: string; uploadUrl: string }>('/api/v1/knowledge-base/uploads', {
          projectId: selectedProject, fileName: selectedFile.name, fileSize: selectedFile.size, languages, tags,
        })
        if (!started.success || !started.data) { toast.error('Could not start the upload'); return }
        const started_ = started.data
        const abort = new AbortController()
        setSendAbort(abort); setSendPercent(0)
        try {
          await putWithProgress(started_.uploadUrl, selectedFile, setSendPercent, abort.signal)
          await api.post(`/api/v1/knowledge-base/uploads/${started_.id}/complete`)
        } catch (error) {
          void api.post(`/api/v1/knowledge-base/uploads/${started_.id}/cancel`).catch(() => undefined)
          toast.error(error instanceof Error ? error.message : 'The upload failed')
          return
        } finally { setSendAbort(null); setSendPercent(null) }
        toast.success(`${selectedFile.name} is uploaded. It is being read in the background; progress is shown below`)
        setSelectedFile(null); setSelectedProject(''); setTagInput(''); setLanguages(['eng']); setUploadDialogOpen(false)
        return
      }
      const isOffice = /\.(docx|xlsx)$/i.test(selectedFile.name)
      if (isOffice && selectedFile.size > 2 * 1024 * 1024) {
        toast.error('This file is too large. The limit is 2 MB')
        return
      }
      const outcome = isOffice
        ? await uploadDocument(selectedProject, selectedFile.name, '', tags, await fileToBase64(selectedFile), selectedCredential || undefined)
        : await uploadDocument(selectedProject, selectedFile.name, await selectedFile.text(), tags, undefined, selectedCredential || undefined)
      if (outcome !== true) {
        toast.error(outcome)
        return
      }
      toast.success(`Uploaded ${selectedFile.name}`)
      setSelectedFile(null)
      setSelectedProject('')
      setSelectedCredential('')
      setTagInput('')
      setUploadDialogOpen(false)
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : 'Failed to upload document')
    } finally {
      setIsUploading(false)
      setAttemptsTick((n) => n + 1)
    }
  }

  const handleDelete = async (id: string, name: string) => {
    try {
      const removed = await removeDocument(id)
      if (!removed) { toast.error(`Failed to delete ${name}`); return }
      toast.success(`Deleted ${name}`)
    } catch {
      toast.error('Failed to delete document')
    }
  }

  const handleViewChunks = (docId: string) => {
    setViewingDocId(docId)
    setCurrentChunks([])
    setChunkDialogOpen(true)
  }

  const [currentChunks, setCurrentChunks] = useState<{ index: number; text: string }[]>([])
  useEffect(() => {
    if (!viewingDocId) return
    void api.get<{ document: Record<string, unknown>; chunks: Record<string, unknown>[] }>(`/api/v1/knowledge-base/${viewingDocId}`).then((res) => {
      if (res.success && res.data) {
        setCurrentChunks((res.data.chunks || []).map((chunk) => ({ index: Number(chunk.chunk_index || 0), text: String(chunk.content || '') })))
      }
    })
  }, [viewingDocId])
  const viewingDoc = viewingDocId
    ? knowledgeBaseItems.find((kb) => kb.id === viewingDocId)
    : null

  return (
    <div className="min-h-screen bg-slate-50 p-4 md:p-6 lg:p-8">
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.3 }}
        className="mx-auto max-w-5xl space-y-6"
      >
        {/* Header */}
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-emerald-100">
              <BookOpen className="h-5 w-5 text-emerald-600" />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">
                Knowledge Base
              </h1>
              <p className="text-sm text-slate-500">
                Manage documents for RAG and AI-powered workflows.
              </p>
            </div>
          </div>
          <Dialog open={uploadDialogOpen} onOpenChange={setUploadDialogOpen}>
            <DialogTrigger asChild>
              <Button className="gap-2 bg-emerald-600 hover:bg-emerald-700">
                <Upload className="h-4 w-4" />
                Upload Document
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Upload Document</DialogTitle>
                <DialogDescription>
                  Upload a document to the knowledge base for processing.
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-4 py-4">
                <div className="space-y-2">
                  <Label htmlFor="kb-file">File</Label>
                  <Input
                    id="kb-file"
                    type="file"
                    accept=".txt,.md,.csv,.json,.pdf,.docx,.xlsx"
                    onChange={(e) => {
                      const file = e.target.files?.[0]
                      if (file) setSelectedFile(file)
                    }}
                  />
                  <p className="text-xs text-slate-400">
                    Supported: .txt, .md, .csv, .json, .docx, .xlsx (up to 2 MB) and .pdf (up to 100 MB and 1,000 pages, including scans). Save older .doc or .xls files as .docx or .xlsx first.
                  </p>
                </div>
                {selectedFile && /\.pdf$/i.test(selectedFile.name) && (
                  <div className="space-y-2">
                    <Label>Languages in the PDF (up to 3)</Label>
                    <div className="flex flex-wrap gap-2">
                      {OCR_LANGUAGE_CHOICES.map((l) => {
                        const on = languages.includes(l.code)
                        return (
                          <Button key={l.code} type="button" size="sm" variant={on ? 'default' : 'outline'} aria-pressed={on}
                            disabled={!on && languages.length >= 3}
                            onClick={() => setLanguages((cur) => on ? (cur.length > 1 ? cur.filter((c) => c !== l.code) : cur) : [...cur, l.code])}>
                            {l.label}
                          </Button>
                        )
                      })}
                    </div>
                    <p className="text-xs text-slate-400">Only used for pages that are pictures of text. Pages with real text are read as they are.</p>
                  </div>
                )}
                <div className="space-y-2">
                  <Label htmlFor="kb-project">Project</Label>
                  <Select value={selectedProject} onValueChange={setSelectedProject}>
                    <SelectTrigger id="kb-project">
                      <SelectValue placeholder="Select a project" />
                    </SelectTrigger>
                    <SelectContent>
                      {projects.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          {p.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="kb-credential">OpenAI credential</Label>
                  <Select value={selectedCredential} onValueChange={setSelectedCredential} disabled={!selectedProject || projectOpenAiCredentials.length === 0}>
                    <SelectTrigger id="kb-credential">
                      <SelectValue placeholder={projectOpenAiCredentials.length > 0 ? 'Select an OpenAI credential' : 'No project credential connected'} />
                    </SelectTrigger>
                    <SelectContent>
                      {projectOpenAiCredentials.map((credential) => (
                        <SelectItem key={credential.id} value={credential.id}>{credential.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-slate-400">
                    {projectOpenAiCredentials.length === 0
                      ? 'Connect a valid OpenAI API-key credential to this project. A local AI endpoint or platform key can be used only when explicitly configured by the deployment.'
                      : 'The selected project credential is used for embeddings. Its secret is never sent to the browser.'}
                  </p>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="kb-tags">Tags (comma separated)</Label>
                  <Input id="kb-tags" value={tagInput} onChange={(e) => setTagInput(e.target.value)} placeholder="brand-voice" />
                  <p className="text-xs text-slate-400">Use brand-voice for your style guide and best-performing posts.</p>
                </div>
              </div>
              {sendPercent !== null && (
                <div className="space-y-1">
                  <Progress value={sendPercent} />
                  <p className="text-xs text-slate-500">Sending the file: {sendPercent}%</p>
                </div>
              )}
              <DialogFooter>
                <Button variant="outline" onClick={() => { sendAbort?.abort(); setUploadDialogOpen(false) }}>
                  Cancel
                </Button>
                <Button
                  className="bg-emerald-600 hover:bg-emerald-700"
                  onClick={handleUpload}
                  disabled={!selectedFile || !selectedProject || isUploading || (projectOpenAiCredentials.length > 1 && !selectedCredential)}
                >
                  {isUploading ? 'Uploading...' : 'Upload'}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>

        {attempts.length > 0 && (
          <Card className="border-amber-200">
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Recent uploads</CardTitle>
              <CardDescription>Large PDFs are read in the background. Uploads that did not finish stay here for 7 days. Fix the reason and upload the file again.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 pt-0">
              {attempts.map((row) => {
                const active = ACTIVE_STATES.includes(row.status)
                const progress = progressOf(row)
                return (
                  <div key={row.id} className="space-y-1 text-sm">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate font-medium text-slate-700">{row.source_path}</p>
                        <p className="text-slate-500">{row.status === 'ready' ? 'Saved' : progress.text}</p>
                        {row.warning && <p className="text-amber-700">{row.warning}</p>}
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {active && <Button size="sm" variant="outline" onClick={() => void cancelBackground(row.id)}>Cancel</Button>}
                        <Badge variant="outline">{new Date(row.created_at).toLocaleString()}</Badge>
                      </div>
                    </div>
                    {active && progress.percent !== null && <Progress value={progress.percent} />}
                  </div>
                )
              })}
            </CardContent>
          </Card>
        )}

        {/* Document List */}
        {items.length === 0 ? (
          <Card>
            <CardContent className="flex flex-col items-center justify-center py-16 text-center">
              <div className="flex h-14 w-14 items-center justify-center rounded-full bg-slate-100 mb-4">
                <Inbox className="h-7 w-7 text-slate-300" />
              </div>
              <p className="font-medium text-slate-600">No documents yet</p>
              <p className="text-sm text-slate-400 mt-1 max-w-sm">
                Upload your first document to start building a knowledge base for AI-powered workflows.
              </p>
              <Button
                className="mt-4 gap-2 bg-emerald-600 hover:bg-emerald-700"
                onClick={() => setUploadDialogOpen(true)}
              >
                <Upload className="h-4 w-4" />
                Upload Document
              </Button>
            </CardContent>
          </Card>
        ) : (
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-lg">Documents</CardTitle>
              <CardDescription>
                {items.length} document{items.length !== 1 ? 's' : ''} in your knowledge base
              </CardDescription>
            </CardHeader>
            <Separator />
            <CardContent className="p-0">
              <motion.div
                variants={container}
                initial="hidden"
                animate="show"
                className="max-h-[32rem] overflow-y-auto divide-y divide-slate-100"
              >
                <AnimatePresence>
                  {items.map((doc) => {
                    const ext = getFileExtension(doc.sourcePath)
                    const projectName = projects.find(
                      (p) => p.id === doc.projectId
                    )?.name

                    return (
                      <motion.div
                        key={doc.id}
                        variants={item}
                        exit={{ opacity: 0, x: -20 }}
                        className="flex items-center gap-4 px-6 py-4"
                      >
                        {/* File Icon */}
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-slate-50">
                          {getFileIcon(ext)}
                        </div>

                        {/* Info */}
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <p className="font-medium text-slate-900 truncate">
                              {doc.sourcePath}
                            </p>
                            {doc.tags?.map((tag) => <Badge key={tag} variant="outline" className="text-xs border-violet-200 text-violet-700">{tag}</Badge>)}
                            {projectName && (
                              <Badge
                                variant="outline"
                                className="text-xs border-slate-200 text-slate-500"
                              >
                                {projectName}
                              </Badge>
                            )}
                          </div>
                          <div className="flex items-center gap-3 mt-1 flex-wrap">
                            <StatusIndicator status={doc.status} />
                            {doc.status === 'ready' && doc.chunkCount > 0 && (
                              <Badge
                                variant="outline"
                                className="text-xs border-emerald-200 text-emerald-600 bg-emerald-50"
                              >
                                {doc.chunkCount} chunk{doc.chunkCount !== 1 ? 's' : ''}
                              </Badge>
                            )}
                            <span className="text-xs text-slate-400">
                              {relativeTime(doc.createdAt)}
                            </span>
                          </div>
                          {doc.status === 'error' && (
                            <p className="text-xs text-rose-500 mt-1">
                              Failed to process document. Please check the file format and try again.
                            </p>
                          )}
                        </div>

                        {/* Actions */}
                        <div className="flex items-center gap-1 shrink-0">
                          {doc.status === 'ready' && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="gap-1.5 text-slate-600 hover:text-slate-900"
                              onClick={() => handleViewChunks(doc.id)}
                            >
                              <Eye className="h-3.5 w-3.5" />
                              View Chunks
                            </Button>
                          )}
                          <Button
                            variant="ghost"
                            size="icon"
                            className="h-8 w-8 text-rose-500 hover:text-rose-600 hover:bg-rose-50"
                            onClick={() => handleDelete(doc.id, doc.source)}
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </motion.div>
                    )
                  })}
                </AnimatePresence>
              </motion.div>
            </CardContent>
          </Card>
        )}

        {/* View Chunks Dialog */}
        <Dialog open={chunkDialogOpen} onOpenChange={setChunkDialogOpen}>
          <DialogContent className="max-w-2xl max-h-[80vh]">
            <DialogHeader>
              <DialogTitle>
                Document Chunks
                {viewingDoc && (
                  <span className="text-slate-400 font-normal ml-2">
                    — {viewingDoc.source}
                  </span>
                )}
              </DialogTitle>
              <DialogDescription>
                {currentChunks.length > 0
                  ? `${currentChunks.length} chunk${currentChunks.length !== 1 ? 's' : ''} generated from this document.`
                  : 'No chunk data available for preview.'}
              </DialogDescription>
            </DialogHeader>
            <div className="max-h-96 overflow-y-auto space-y-3 py-2">
              {currentChunks.length === 0 ? (
                <div className="flex flex-col items-center py-8 text-center">
                  <Database className="h-8 w-8 text-slate-300 mb-2" />
                  <p className="text-sm text-slate-500">
                    Chunk data not available for this document.
                  </p>
                </div>
              ) : (
                currentChunks.map((chunk) => (
                  <div
                    key={chunk.index}
                    className="rounded-lg border border-slate-200 bg-slate-50 p-3"
                  >
                    <div className="flex items-center gap-2 mb-1.5">
                      <Badge
                        variant="outline"
                        className="text-xs font-mono border-slate-300"
                      >
                        #{chunk.index}
                      </Badge>
                    </div>
                    <p className="text-sm text-slate-600 leading-relaxed line-clamp-3">
                      {chunk.text}
                    </p>
                  </div>
                ))
              )}
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setChunkDialogOpen(false)}>
                Close
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </motion.div>
    </div>
  )
}
