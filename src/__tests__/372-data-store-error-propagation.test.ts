import { describe, expect, it } from 'bun:test'
import { ServiceError } from '@/lib/service-errors'

describe('Data Store repository failure propagation', () => {
  it('uses typed service errors for read and delete failures instead of returning empty data', async () => {
    const source = await Bun.file('src/services/data-stores.ts').text()
    expect(source).toContain("throw new ServiceError('DATA_STORE_LOOKUP_FAILED'")
    expect(source).toContain("throw new ServiceError('DATA_STORE_LOOKUP_FAILED'")
    expect(source).toContain("throw new ServiceError('DATA_STORE_ROWS_READ_FAILED'")
    expect(source).toContain("throw new ServiceError('DATA_STORE_EXPORT_READ_FAILED'")
    expect(source).toContain("throw new ServiceError('DATA_STORE_DELETE_FAILED'")
  })

  it('maps operational failures to safe HTTP statuses without exposing database details', async () => {
    const api = await Bun.file('src/lib/api-handler.ts').text()
    expect(api).toContain('err instanceof ServiceError')
    expect(api).toContain("serviceUnavailable('Data Store service temporarily unavailable')")
    const error = new ServiceError('DATA_STORE_READ_FAILED', 503, 'Data Store service temporarily unavailable', new Error('SQL details'))
    expect(error.statusCode).toBe(503)
    expect(error.message).not.toContain('SQL details')
  })
})
