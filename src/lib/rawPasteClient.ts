import type { User } from 'firebase/auth'
import type { DataPasteInput, DataPastePreviewPlan } from './dataPasteTypes'
import type { SourceComparison } from './sourceComparison'

export interface RawPastePreview {
  plan: DataPastePreviewPlan
  digest: string
  previewAt: string
  sourceComparison?: SourceComparison
  applyMessage?: string
}
export interface RawPasteApplied {
  changedCount: number
  publicationCount: number
  alreadyApplied?: boolean
  alreadyUndone?: boolean
  importId?: string
  canUndo?: boolean
}

export interface RawPasteLastImport {
  importId: string
  kind: DataPasteInput['kind']
  period: string
  changedCount: number
  appliedAt: string
  canUndo: boolean
}
export interface RawPasteUndone {
  importId: string
  restoredCount: number
  changedDocumentCount: number
  publicationCount: number
  alreadyUndone: boolean
}
export class RawPasteRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

const canceledRequest = () => new DOMException('The request was aborted.', 'AbortError')
const assertNotAborted = (signal?: AbortSignal) => { if (signal?.aborted) throw canceledRequest() }

/** Firebase token refresh and body decoding do not themselves observe fetch's signal. */
function abortable<T>(work: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  assertNotAborted(signal)
  if (!signal) return work()
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const finish = (complete: () => void) => {
      if (settled) return
      settled = true
      signal.removeEventListener('abort', onAbort)
      complete()
    }
    const onAbort = () => finish(() => reject(canceledRequest()))
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) { onAbort(); return }
    void Promise.resolve().then(() => { assertNotAborted(signal); return work() })
      .then(value => finish(() => resolve(value)), caught => finish(() => reject(caught)))
  })
}

async function requestImport(user: User, payload: object, assertSession: () => void, signal?: AbortSignal) {
  assertNotAborted(signal)
  assertSession()
  const token = await abortable(() => user.getIdToken(), signal)
  assertNotAborted(signal)
  assertSession()
  const response = await abortable(() => fetch('/api/raw-import', {
    method: 'POST', redirect: 'error', signal,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  }), signal)
  let data
  try { data = await abortable(() => response.json(), signal) }
  catch (caught) {
    assertNotAborted(signal)
    if (caught instanceof Error && caught.name === 'AbortError') throw caught
    data = null
  }
  assertNotAborted(signal)
  assertSession()
  if (!response.ok || !data) throw new RawPasteRequestError(
    typeof data?.message === 'string' ? data.message : '서버 응답을 확인하지 못했습니다. 다시 내용을 확인해주세요.', response.status,
  )
  return data
}

export async function previewRawPaste(user: User, input: DataPasteInput, assertSession: () => void, signal?: AbortSignal): Promise<RawPastePreview> {
  const data = await requestImport(user, { operation: 'preview', input }, assertSession, signal)
  if (!data.plan || !data.plan.summary || !Array.isArray(data.plan.rows) || !Array.isArray(data.plan.issues)
    || typeof data.digest !== 'string' || typeof data.previewAt !== 'string') {
    throw new RawPasteRequestError('미리보기 결과를 확인하지 못했습니다. 다시 시도해주세요.', 502)
  }
  return data as RawPastePreview
}

export async function applyRawPaste(user: User, input: DataPasteInput, preview: RawPastePreview, assertSession: () => void, signal?: AbortSignal): Promise<RawPasteApplied> {
  const data = await requestImport(user, { operation: 'apply', input, digest: preview.digest, previewAt: preview.previewAt }, assertSession, signal)
  if (!Number.isSafeInteger(data.changedCount) || data.changedCount < 0 || !Number.isSafeInteger(data.publicationCount) || data.publicationCount < 0) {
    throw new RawPasteRequestError('반영 결과를 확인하지 못했습니다. 다시 내용을 확인해주세요.', 502)
  }
  return data as RawPasteApplied
}

export async function checkRawPaste(user: User, assertSession: () => void, signal?: AbortSignal): Promise<RawPasteLastImport | null> {
  const data = await requestImport(user, { operation: 'check' }, assertSession, signal)
  const last = data.lastImport
  if (last === undefined || last === null) return null
  if (typeof last.importId !== 'string' || !/^[a-f0-9]{64}$/.test(last.importId)
    || !['lumpSum', 'subscription', 'appointments'].includes(last.kind)
    || typeof last.period !== 'string' || !/^\d{4}-\d{2}$/.test(last.period)
    || !Number.isSafeInteger(last.changedCount) || last.changedCount < 0
    || typeof last.appliedAt !== 'string' || typeof last.canUndo !== 'boolean') {
    throw new RawPasteRequestError('최근 저장 정보를 확인하지 못했습니다.', 502)
  }
  return last as RawPasteLastImport
}

export async function undoRawPaste(user: User, importId: string, assertSession: () => void, signal?: AbortSignal): Promise<RawPasteUndone> {
  const data = await requestImport(user, { operation: 'undo', importId }, assertSession, signal)
  if (data.importId !== importId || !Number.isSafeInteger(data.restoredCount) || data.restoredCount < 0
    || !Number.isSafeInteger(data.changedDocumentCount) || data.changedDocumentCount < 0
    || !Number.isSafeInteger(data.publicationCount) || data.publicationCount < 0
    || typeof data.alreadyUndone !== 'boolean') throw new RawPasteRequestError('원복 결과를 확인하지 못했습니다.', 502)
  return data as RawPasteUndone
}
