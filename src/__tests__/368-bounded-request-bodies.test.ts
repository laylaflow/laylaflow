import { describe, expect, it } from 'bun:test'
import {
  readBoundedRequestBytes,
  readBoundedOptionalRequestJson,
  readBoundedRequestJson,
  RequestBodyTooLargeError,
  InvalidRequestBodyError,
} from '@/services/http-utils'

describe('bounded request body readers', () => {
  it('rejects a streamed body before exceeding the byte limit', async () => {
    const request = new Request('https://app.test/api', { method: 'POST', body: '12345' })
    await expect(readBoundedRequestBytes(request, 4)).rejects.toBeInstanceOf(RequestBodyTooLargeError)
  })

  it('accepts valid bounded JSON', async () => {
    const request = new Request('https://app.test/api', { method: 'POST', body: JSON.stringify({ enabled: true }) })
    await expect(readBoundedRequestJson(request, 128)).resolves.toEqual({ enabled: true })
  })

  it('treats an empty optional JSON body as an empty object', async () => {
    const request = new Request('https://app.test/api', { method: 'POST', body: '' })
    await expect(readBoundedOptionalRequestJson(request, 128)).resolves.toEqual({})
  })

  it('rejects malformed JSON with a typed error', async () => {
    const request = new Request('https://app.test/api', { method: 'POST', body: '{' })
    await expect(readBoundedRequestJson(request, 128)).rejects.toBeInstanceOf(InvalidRequestBodyError)
  })
})
