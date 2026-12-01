import type { User } from 'firebase/auth'
import type { DataPasteInput, DataPastePreviewPlan } from './dataPasteTypes'

export interface RawPastePreview {
  plan: DataPastePreviewPlan
  digest: string
  previewAt: string
}
export interface RawPasteApplied {
  changedCount: number
  publicationCount: number
  alreadyApplied?: boolean
}
export class RawPasteRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message) }
}

async function requestImport(user: User, payload: object, assertSession: () => void, signal?: AbortSignal) {
  assertSession()
  const token = await user.getIdToken()
  assertSession()
  const response = await fetch('/api/raw-import', {
    method: 'POST', redirect: 'error', signal,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const data = await response.json().catch(() => null)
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
