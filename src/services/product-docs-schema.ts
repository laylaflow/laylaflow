import { z } from 'zod'

/** Validation contract shared by the operator CMS routes and regression tests. */
export const ProductDocsArticleSchema = z.object({
  slug: z.string().trim().min(3).max(120).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  title: z.string().trim().min(3).max(180),
  category: z.string().trim().min(2).max(80),
  summary: z.string().max(500).default(''),
  content_md: z.string().min(1).max(100_000),
  status: z.enum(['draft','published','archived']).default('draft'),
  source_urls: z.array(z.string().url().max(2048)).max(20).default([])
    .refine((urls) => urls.every((u) => {
      try { const parsed = new URL(u); return parsed.protocol === 'https:' || parsed.protocol === 'http:' } catch { return false }
    }), { message: 'Source references must be http(s) URLs' }),
})
