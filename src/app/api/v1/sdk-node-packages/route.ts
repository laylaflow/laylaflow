import { createHandlers, ok, badRequest, forbidden, serverError, requireOrgRole, parseValidatedPagination, paginatedResponse } from '@/lib/api-handler'
import { sanitizeSearchTerm } from '@/lib/postgrest-search'
import { supabaseAdmin, TABLES } from '@/lib/db'
import { validateSdkManifest, validateSdkTarball, submitSdkNodePackage, type SdkManifest } from '@/services/sdk-node-packages'
import { readBoundedRequestJson } from '@/services/http-utils'
import { requestLogger } from '@/lib/logger'

/**
 * GET  /api/v1/sdk-node-packages — browse published SDK node packages.
 * POST /api/v1/sdk-node-packages — submit a new package (multipart:
 *        manifest JSON + tarball Buffer).
 *
 * The submit route accepts a JSON body with two fields:
 *   {
 *     manifest: SdkManifest,
 *     tarballBase64: string (base64-encoded gzipped tar)
 *   }
 *
 * Owner/admin only for POST; member-and-above for GET.
 *
 * The route validates the manifest and tarball, computes the SHA-256
 * hash, uploads the tarball to Supabase Storage, and inserts the
 * package row via submitSdkNodePackage.
 */
const MAX_BODY_BYTES = 8 * 1024 * 1024 // 8 MB to allow a 5 MB tarball + base64 overhead + manifest

const handlers = createHandlers({
  maxBodyBytes: 8 * 1024 * 1024,
  async GET(req, ctx) {
    const paginationResult = parseValidatedPagination(req, ['install_count', 'created_at', 'updated_at', 'name'])
    if ('error' in paginationResult) return badRequest(paginationResult.error)
    const pagination = paginationResult.data
    const page = pagination.page
    const pageSize = pagination.limit

    let query = supabaseAdmin
      .from(TABLES.sdk_node_packages)
      .select('id, name, key, description, version, node_type, runtime, status, install_count, publisher_name, published_at, created_at, updated_at', { count: 'exact' })
      .eq('status', 'published')
      .order(pagination.sortBy, { ascending: pagination.sort === 'asc' })
      .range((page - 1) * pageSize, page * pageSize - 1)

    const search = sanitizeSearchTerm(pagination.search)
    if (search) query = query.or(`name.ilike.%${search}%,description.ilike.%${search}%`)

    const { data, count, error } = await query
    if (error) return serverError('Failed to fetch SDK node packages')
    return ok(paginatedResponse(data || [], page, pageSize, count ?? 0))
  },

  async POST(req, ctx) {
    const denial = requireOrgRole(ctx, ['owner', 'admin']); if (denial) return denial
    const log = requestLogger(req, ctx)

    let body: Record<string, unknown>
    try { body = await readBoundedRequestJson(req, MAX_BODY_BYTES) } catch { return badRequest('Invalid or oversized JSON body') }

    const manifestRaw = body.manifest
    const tarballBase64 = typeof body.tarballBase64 === 'string' ? body.tarballBase64 : ''
    if (!manifestRaw || typeof manifestRaw !== 'object' || Array.isArray(manifestRaw)) {
      return badRequest('manifest is required and must be a JSON object')
    }
    if (!tarballBase64) {
      return badRequest('tarballBase64 is required (base64-encoded gzipped tar)')
    }

    // Validate the manifest.
    const manifestValidation = validateSdkManifest(manifestRaw)
    if (!manifestValidation.valid) {
      return badRequest(`Manifest validation failed: ${manifestValidation.errors.join('; ')}`)
    }
    const manifest = manifestRaw as SdkManifest

    // Decode and validate the tarball.
    let tarball: Buffer
    try {
      tarball = Buffer.from(tarballBase64, 'base64')
    } catch {
      return badRequest('tarballBase64 is not valid base64')
    }
    const tarballValidation = validateSdkTarball(tarball)
    if (!tarballValidation.valid) {
      return badRequest(`Tarball validation failed: ${tarballValidation.errors.join('; ')}`)
    }

    // Upload the tarball to Supabase Storage. The bucket is
    // 'sdk-node-packages'; the path is <orgId>/<key>/<version>/<sha256>.tar.gz.
    // The route uploads BEFORE inserting the row so a Storage failure
    // does not leave a dangling row; the row insert records the
    // storage path.
    const storagePath = `${ctx.orgId}/${manifest.key}/${manifest.version}/${tarballValidation.sha256}.tar.gz`
    try {
      const { error: uploadError } = await supabaseAdmin.storage
        .from('sdk-node-packages')
        .upload(storagePath, tarball, { contentType: 'application/gzip', upsert: false })
      if (uploadError) {
        log.error({ error: uploadError, storagePath }, 'Failed to upload SDK tarball to Storage')
        return serverError('Failed to upload the SDK tarball')
      }
    } catch (uploadErr) {
      log.error({ error: uploadErr, storagePath }, 'Storage upload threw')
      return serverError('Failed to upload the SDK tarball')
    }

    // Submit the package (validates manifest again, checks for conflicts, inserts the row).
    const result = await submitSdkNodePackage({
      orgId: ctx.orgId,
      userId: ctx.userId,
      manifest,
      tarballSha256: tarballValidation.sha256,
      tarballBytes: tarballValidation.bytes,
      tarballStoragePath: storagePath,
    })
    if (!result.ok || !result.package) {
      // Clean up the uploaded tarball so a failed insert does not
      // leave an orphan in Storage.
      try {
        await supabaseAdmin.storage.from('sdk-node-packages').remove([storagePath])
      } catch {
        // Best-effort cleanup; log and continue.
      }
      return badRequest(result.error || 'Failed to submit SDK node package')
    }
    log.info({ id: result.package.id, key: manifest.key, version: manifest.version }, 'SDK node package submitted')
    return ok(result.package)
  },
})

export const { GET, POST } = handlers
