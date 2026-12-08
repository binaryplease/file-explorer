import { describe, expect, test } from 'bun:test'
import { launchRequestRefusal, type LaunchRequestHeaders } from './launch-request-guard'

function headersOf(overrides: Partial<LaunchRequestHeaders>): LaunchRequestHeaders {
  return {
    contentType: 'application/json',
    origin: null,
    secFetchSite: null,
    host: 'localhost:3000',
    ...overrides,
  }
}

describe('launchRequestRefusal', () => {
  test('refuses every body a page can send without a preflight with 415', () => {
    for (const contentType of [
      'application/x-www-form-urlencoded',
      'multipart/form-data; boundary=----x',
      'text/plain',
      'text/plain;charset=UTF-8',
    ]) {
      expect(launchRequestRefusal(headersOf({ contentType }), [])?.statusCode).toBe(415)
    }
  })

  test('refuses a request without a content type with 415', () => {
    expect(launchRequestRefusal(headersOf({ contentType: null }), [])?.statusCode).toBe(415)
  })

  test('accepts JSON with parameters and in any letter case', () => {
    expect(
      launchRequestRefusal(headersOf({ contentType: 'Application/JSON; charset=utf-8' }), []),
    ).toBeNull()
  })

  test('accepts a non-browser client that sends neither Origin nor Sec-Fetch-Site', () => {
    expect(launchRequestRefusal(headersOf({}), [])).toBeNull()
  })

  test('refuses a cross-site Origin with 403', () => {
    const refusal = launchRequestRefusal(
      headersOf({ origin: 'https://attacker.example', secFetchSite: 'cross-site' }),
      [],
    )
    expect(refusal?.statusCode).toBe(403)
  })

  test('refuses a cross-site fetch that sends no Origin with 403', () => {
    expect(launchRequestRefusal(headersOf({ secFetchSite: 'cross-site' }), [])?.statusCode).toBe(
      403,
    )
  })

  test('refuses another port on the same host (same-site, not same-origin) with 403', () => {
    const refusal = launchRequestRefusal(
      headersOf({ origin: 'http://localhost:8080', secFetchSite: 'same-site' }),
      [],
    )
    expect(refusal?.statusCode).toBe(403)
  })

  test('refuses an opaque `null` Origin with 403', () => {
    expect(launchRequestRefusal(headersOf({ origin: 'null' }), [])?.statusCode).toBe(403)
  })

  test("accepts the explorer's own page by Sec-Fetch-Site, even behind the dev proxy", () => {
    // Vite's proxy rewrites Host to the API port; the browser's verdict stands.
    const headers = headersOf({
      origin: 'http://127.0.0.1:5173',
      secFetchSite: 'same-origin',
      host: '127.0.0.1:3000',
    })
    expect(launchRequestRefusal(headers, [])).toBeNull()
  })

  test('without Sec-Fetch-Site, accepts an Origin whose host is the Host header', () => {
    expect(launchRequestRefusal(headersOf({ origin: 'http://localhost:3000' }), [])).toBeNull()
  })

  test('without Sec-Fetch-Site, refuses an Origin whose host differs from Host', () => {
    expect(
      launchRequestRefusal(headersOf({ origin: 'http://evil.example' }), [])?.statusCode,
    ).toBe(403)
  })

  test('accepts an Origin listed in the allowlist', () => {
    const headers = headersOf({ origin: 'http://127.0.0.1:4600', secFetchSite: 'cross-site' })
    expect(launchRequestRefusal(headers, ['http://127.0.0.1:4600'])).toBeNull()
  })
})
