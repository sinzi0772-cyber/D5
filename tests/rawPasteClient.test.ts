import assert from 'node:assert/strict'
import type { User } from 'firebase/auth'
import { previewRawPaste, RawPasteRequestError } from '../src/lib/rawPasteClient'

const input = { kind: 'lumpSum' as const, period: '', text: 'synthetic clipboard only', scope: 'detected-month' as const }
const responseData = { plan: { summary: { updated: 0, ready: false }, rows: [], issues: [] }, digest: 'a'.repeat(64), previewAt: '2026-12-02T00:00:00.000Z' }
const user = (getIdToken: () => Promise<string>) => ({ getIdToken } as unknown as User)
const originalFetch = globalThis.fetch
const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const isAbort = (caught: unknown) => caught instanceof Error && caught.name === 'AbortError'
const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0))
try {
  // A canceled request must not initiate authentication refresh or a network request.
  {
    let tokens = 0, fetches = 0
    const controller = new AbortController(); controller.abort()
    globalThis.fetch = async () => { fetches++; return Response.json(responseData) }
    await assert.rejects(previewRawPaste(user(async () => { tokens++; return 'synthetic-token' }), input, () => {}, controller.signal), isAbort)
    assert.equal(tokens, 0); assert.equal(fetches, 0)
  }
  // Firebase can leave getIdToken pending. Abort still settles this request immediately.
  {
    const token = deferred<string>(), started = deferred<void>()
    let fetches = 0, checks = 0
    const controller = new AbortController()
    globalThis.fetch = async () => { fetches++; return Response.json(responseData) }
    const pending = previewRawPaste(user(() => { started.resolve(); return token.promise }), input, () => checks++, controller.signal)
    await started.promise; controller.abort()
    await assert.rejects(pending, isAbort)
    token.resolve('late-synthetic-token'); await flush()
    assert.equal(fetches, 0, 'Late token resolution cannot start fetch after cancellation')
    assert.equal(checks, 1)
  }
  // Successful requests retain the token, payload, signal and all three session checks.
  {
    const controller = new AbortController(); let checks = 0, fetches = 0
    globalThis.fetch = async (url, options) => {
      fetches++; assert.equal(url, '/api/raw-import'); assert.equal(options?.signal, controller.signal)
      assert.equal((options?.headers as Record<string, string>).authorization, 'Bearer synthetic-token')
      assert.deepEqual(JSON.parse(String(options?.body)), { operation: 'preview', input })
      return Response.json(responseData)
    }
    const actual = await previewRawPaste(user(async () => 'synthetic-token'), input, () => checks++, controller.signal)
    assert.deepEqual(actual, responseData); assert.equal(checks, 3); assert.equal(fetches, 1)
  }
  // HTTP errors keep their original status and safe server message.
  {
    globalThis.fetch = async () => Response.json({ message: 'Synthetic service failure' }, { status: 503 })
    await assert.rejects(previewRawPaste(user(async () => 'synthetic-token'), input, () => {}), caught => caught instanceof RawPasteRequestError && caught.status === 503 && caught.message === 'Synthetic service failure')
  }
  // Cancellation also bounds a fetch implementation which does not honor the signal.
  {
    const network = deferred<Response>(), started = deferred<void>()
    let jsonCalls = 0
    const controller = new AbortController()
    globalThis.fetch = async () => { started.resolve(); return network.promise }
    const pending = previewRawPaste(user(async () => 'synthetic-token'), input, () => {}, controller.signal)
    await started.promise; controller.abort(); await assert.rejects(pending, isAbort)
    network.resolve({ ok: true, status: 200, json: async () => { jsonCalls++; return responseData } } as Response)
    await flush(); assert.equal(jsonCalls, 0, 'A late fetch result cannot decode its body after cancellation')
  }
  // Abort during JSON decoding must propagate, rather than become a false malformed response.
  {
    const body = deferred<unknown>(), started = deferred<void>()
    let checks = 0
    const controller = new AbortController()
    globalThis.fetch = async () => ({ ok: true, status: 200, json: () => { started.resolve(); return body.promise } } as Response)
    const pending = previewRawPaste(user(async () => 'synthetic-token'), input, () => checks++, controller.signal)
    await started.promise; controller.abort(); await assert.rejects(pending, isAbort)
    body.resolve(responseData); await flush(); assert.equal(checks, 2, 'A canceled body does not run post-response session logic')
  }
  // Session changes during token acquisition still prevent any API transmission.
  {
    let checks = 0, fetches = 0
    globalThis.fetch = async () => { fetches++; return Response.json(responseData) }
    await assert.rejects(previewRawPaste(user(async () => 'synthetic-token'), input, () => { if (++checks === 2) throw new Error('Synthetic session changed') }), /Synthetic session changed/)
    assert.equal(fetches, 0)
  }
  // Non-abort body errors preserve the existing malformed-response behavior.
  {
    globalThis.fetch = async () => new Response('not JSON', { status: 502 })
    await assert.rejects(previewRawPaste(user(async () => 'synthetic-token'), input, () => {}), caught => caught instanceof RawPasteRequestError && caught.status === 502)
  }
  console.log('rawPasteClient: token/fetch/body cancellation, late-result protection, session checks and HTTP errors passed')
} finally { globalThis.fetch = originalFetch }
