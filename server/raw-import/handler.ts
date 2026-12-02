import { createHash } from 'node:crypto'
import { compareSource } from './source-comparison'
import { buildRawPastePlan, type RawPasteInput, type RawPastePlan } from '../../src/lib/rawPasteImport'
import { buildAppointmentPastePlan } from '../../src/lib/appointmentPasteImport'
import type { DataPasteInput } from '../../src/lib/dataPasteTypes'
import { inferDataPasteScope } from '../../src/lib/dataPasteScope'
import { isValidDeliveryDate } from '../../src/lib/deliverySchedule'
import { isPartnerAppointmentType } from '../../src/lib/partnerAppointments'
import { leadFromDocument } from '../../src/lib/leadDocument'
import { caseBasisFor } from '../../src/lib/caseBasis'
import { customerIdentityKey, maskCustomerName } from '../../src/lib/salesRaw'
import { isFinancialOwnerFor, lumpSumAmountFor, purchaseAmountSourceFor, subscriptionAmountFor } from '../../src/lib/salesFinance'
import { canonicalPartnerName } from '../../src/lib/partners'
import { PARTNER_ACCOUNTS } from '../../src/lib/partnerIdentity'
import { buildPartnerPublication } from '../../src/lib/partnerPublication'
import { normalizeLoginId } from '../../src/lib/loginIdentity'
import type { Lead } from '../../src/types'
import { CaseSharingIdentityError, getCaseSharingAccessToken, verifyFirebaseIdToken } from '../case-sharing/identity'
import { getRawImportUndoSummary, prepareRawImportUndo, undoRawImport, RawImportUndoError } from './undo'
import { APPOINTMENT_CREATE_FIELDS, createRawImportStore, isRawImportProfile, RawImportStoreError, type RawImportActor, type RawImportDocument, type RawImportStore } from './firestore'

const maxBytes = 4_000_000
const maxChanges = 450
const confirmationLifetimeMs = 30 * 60 * 1000
const globalRoles = ['admin', 'store_manager', 'assistant_manager']
type Data = Record<string, unknown>
type ImportRequest = { operation: 'check' } | { operation: 'undo'; importId: string } | { operation: 'preview'; input: DataPasteInput }
  | { operation: 'apply'; input: DataPasteInput; digest: string; previewAt: string }
type AppointmentPlan = ReturnType<typeof buildAppointmentPastePlan>
type AnyPastePlan = RawPastePlan | AppointmentPlan
type SafeChange = { leadId: string; fields: Data }
export interface RawImportDependencies {
  verifyToken(token: string): Promise<{ uid: string; email: string }>
  accessToken(oidcToken: string): Promise<string>
  store(token: string): RawImportStore
  now(): string
}
const defaults: RawImportDependencies = {
  verifyToken: verifyFirebaseIdToken, accessToken: getCaseSharingAccessToken,
  store: createRawImportStore, now: () => new Date().toISOString(),
}
const record = (value: unknown): value is Data => value !== null && typeof value === 'object' && !Array.isArray(value)
const only = (value: Data, keys: readonly string[]) => Object.keys(value).every(key => keys.includes(key))
const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex')
const validIso = (value: unknown): value is string => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value
function json(body: object, status = 200) { return Response.json(body, { status, headers: { 'cache-control': 'no-store' } }) }
function failure(status: number, code: string, message: string) { return json({ code, message }, status) }
export class RawImportRequestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); this.name = 'RawImportRequestError' }
}
function parsedRequest(value: unknown): ImportRequest | null {
  if (!record(value)) return null
  if (value.operation === 'check') return only(value, ['operation']) ? { operation: 'check' } : null
  if (value.operation === 'undo') return only(value, ['operation', 'importId']) && typeof value.importId === 'string' && /^[a-f0-9]{64}$/.test(value.importId) ? { operation: 'undo', importId: value.importId } : null
  if (!['preview', 'apply'].includes(String(value.operation)) || !record(value.input)
    || !only(value.input, ['kind', 'period', 'text', 'completeMonth', 'scope'])) return null
  const input = value.input
  const autoScope = input.scope === 'detected-month'
  if (!['lumpSum', 'subscription', 'appointments'].includes(String(input.kind)) || typeof input.period !== 'string'
    || (autoScope ? input.period !== '' || input.completeMonth !== undefined && input.completeMonth !== false : !/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(input.period) || typeof input.completeMonth !== 'boolean')
    || input.scope !== undefined && !autoScope || typeof input.text !== 'string' || !input.text.trim()
    || Buffer.byteLength(input.text, 'utf8') > maxBytes) return null
  if (value.operation === 'preview') return only(value, ['operation', 'input']) ? value as unknown as ImportRequest : null
  return only(value, ['operation', 'input', 'digest', 'previewAt']) && typeof value.digest === 'string'
    && /^[a-f0-9]{64}$/.test(value.digest) && validIso(value.previewAt) ? value as unknown as ImportRequest : null
}
function inputHashFor(input: DataPasteInput) {
  return sha256(JSON.stringify({ kind: input.kind, period: input.period, text: input.text, completeMonth: input.completeMonth, scope: input.scope }))
}
function confirmationFor(actor: RawImportActor, inputHash: string, previewAt: string, documents: RawImportDocument[]) {
  const revisions = documents.map(({ id, updateTime }) => [id, updateTime]).sort((a, b) => a[0].localeCompare(b[0], 'en'))
  return sha256(JSON.stringify({ version: 1, actor, inputHash, previewAt, revisions }))
}
function scopedPreview(plan: AnyPastePlan, leads: Lead[], actor: RawImportActor, detectedPeriod?: string) {
  const canManageAll = globalRoles.includes(actor.role)
  const ownedIds = new Set(leads.filter(lead => lead.managerEmployeeNo === actor.employeeNo).map(lead => lead.id))
  const rows = canManageAll ? plan.rows : plan.rows.filter(row => row.disposition !== 'out-of-scope' && (!row.leadId || ownedIds.has(row.leadId)))
    .map(row => row.leadId ? row : { customerName: row.customerName, phoneLast4: row.phoneLast4, disposition: row.disposition, reason: row.reason })
  return { summary: { ...plan.summary, ...(detectedPeriod ? { detectedPeriod } : {}) }, rows, issues: plan.issues }
}
function assertDerivedMoneyPatches(patches: { leadId: string; fields: Data }[], leads: Lead[], documents: RawImportDocument[], input: RawPasteInput) {
  const byId = new Map(leads.map(lead => [lead.id, lead]))
  const dataById = new Map(documents.map(document => [document.id, document.data]))
  const patchById = new Map(patches.map(patch => [patch.leadId, patch.fields]))
  const selected = input.kind === 'lumpSum' ? 'lumpSumAmount' : 'subscriptionAmount'
  const opposite = input.kind === 'lumpSum' ? 'subscriptionAmount' : 'lumpSumAmount'
  const sourceKey = input.kind === 'lumpSum' ? 'lumpSumSourceId' : 'subscriptionSourceId'
  const oppositeType = input.kind === 'lumpSum' ? '구독' : '일시불'
  const moneyFields = ['lumpSumAmount', 'subscriptionAmount', 'purchaseAmount', 'purchaseType']
  const fail: () => never = () => { throw new RawImportRequestError(409, 'IMPORT_MANUAL_AMOUNT_PROTECTED', '기존 수기금액과 묶음 금액 기준을 확인한 뒤 다시 반영해주세요.') }
  for (const patch of patches) {
    if (!Object.keys(patch.fields).some(key => moneyFields.includes(key))) continue
    const lead = byId.get(patch.leadId)!, fields = patch.fields
    if (purchaseAmountSourceFor(lead, input.kind).kind === 'manual') fail()
    const next = { ...lead, ...fields } as Lead
    const derivedAmount = purchaseAmountSourceFor(next, input.kind).rawAmount
    if (typeof derivedAmount !== 'number' || !Number.isSafeInteger(derivedAmount) || derivedAmount < 0
      || (input.kind === 'lumpSum' ? lumpSumAmountFor(next) : subscriptionAmountFor(next)) !== derivedAmount
      || selected in fields && fields[selected] !== derivedAmount) fail()
    const otherAmount = input.kind === 'lumpSum' ? subscriptionAmountFor(lead) : lumpSumAmountFor(lead)
    const definedOther = typeof lead[opposite] === 'number' || lead.purchaseType === oppositeType && typeof lead.purchaseAmount === 'number'
    const expectedType = definedOther ? '일시불+구독' : input.kind === 'lumpSum' ? '일시불' : '구독'
    if ('purchaseAmount' in fields && fields.purchaseAmount !== derivedAmount + otherAmount || 'purchaseType' in fields && fields.purchaseType !== expectedType) fail()
    if (opposite in fields) {
      const original = dataById.get(lead.id)!
      if (original[opposite] !== undefined || original.purchaseType !== oppositeType || typeof original.purchaseAmount !== 'number'
        || fields[opposite] !== otherAmount || original.purchaseAmount !== otherAmount) fail()
    }
    const members = lead.caseGroupId ? leads.filter(member => member.caseGroupId === lead.caseGroupId) : []
    const before = caseBasisFor(members), after = caseBasisFor(members.map(member => ({ ...member, ...patchById.get(member.id) } as Lead)))
    if (lead.caseGroupId && (before.status !== 'resolved' || after.status !== 'resolved' || !before.basis || after.basis?.id !== before.basis.id
      || JSON.stringify(before.mergeMemberIds) !== JSON.stringify(after.mergeMemberIds)
      || members.some(member => canonicalPartnerName(member.partnerName) !== canonicalPartnerName(lead.partnerName)))) fail()
    if (!isFinancialOwnerFor(lead, input.kind)) {
      if (!lead.caseGroupId) fail()
      const ownerId = lead[sourceKey] || lead.id, owner = byId.get(ownerId), ownerFields = patchById.get(ownerId)
      const basisOwnerId = before.basis?.[sourceKey] || before.basis?.id
      if (before.status !== 'resolved' || after.status !== 'resolved' || !before.basis || after.basis?.id !== before.basis.id
        || JSON.stringify(before.mergeMemberIds) !== JSON.stringify(after.mergeMemberIds) || basisOwnerId !== ownerId
        || !owner || !ownerFields || (input.kind === 'lumpSum' ? lumpSumAmountFor({ ...owner, ...ownerFields } as Lead) : subscriptionAmountFor({ ...owner, ...ownerFields } as Lead)) !== derivedAmount || owner.caseGroupId !== lead.caseGroupId
        || owner[sourceKey] && owner[sourceKey] !== owner.id
        || customerIdentityKey(owner.customerName, owner.phoneLast4) !== customerIdentityKey(lead.customerName, lead.phoneLast4)
        || canonicalPartnerName(owner.partnerName) !== canonicalPartnerName(lead.partnerName)
        || members.some(member => member.caseBasisLeadId !== before.basis!.id)
        || purchaseAmountSourceFor(owner, input.kind).kind === 'manual') fail()
    }
  }
}
function checkedPatches(plan: RawPastePlan, leads: Lead[], documents: RawImportDocument[], actor: RawImportActor, input: RawPasteInput) {
  const byId = new Map(leads.map(lead => [lead.id, lead]))
  const dataById = new Map(documents.map(document => [document.id, document.data]))
  const seen = new Set<string>()
  if (plan.patches.length > maxChanges) throw new RawImportRequestError(413, 'IMPORT_TOO_MANY_CHANGES', '반영할 고객이 너무 많습니다. 자료를 나누어 확인해주세요.')
  const patches = plan.patches.map(patch => {
    const lead = byId.get(patch.leadId)
    const field = input.kind === 'lumpSum' ? 'salesRawPeriods' : 'subscriptionRawPeriods'
    if (!lead || seen.has(lead.id) || !globalRoles.includes(actor.role) && lead.managerEmployeeNo !== actor.employeeNo
      || Object.keys(patch.fields).some(key => ![field, 'updatedAt', 'lumpSumAmount', 'subscriptionAmount', 'purchaseAmount', 'purchaseType'].includes(key)) || !record(patch.fields[field])) {
      throw new RawImportRequestError(403, 'IMPORT_SCOPE_CHANGED', '반영 대상이나 담당자가 변경되었습니다. 다시 확인해주세요.')
    }
    seen.add(lead.id)
    const periods = patch.fields[field] as Record<string, unknown>
    const previous = lead[field] ?? {}
    const keys = new Set([...Object.keys(periods), ...Object.keys(previous)])
    if ([...keys].some(key => key !== input.period && JSON.stringify(periods[key]) !== JSON.stringify(previous[key]))) {
      throw new RawImportRequestError(409, 'IMPORT_INVALID_PERIOD', '선택한 월 이외의 자료는 변경할 수 없습니다.')
    }
    const fields: Data = { ...patch.fields }
    const original = dataById.get(lead.id)!
    const opposite = input.kind === 'lumpSum' ? 'subscriptionAmount' : 'lumpSumAmount'
    const oppositeType = input.kind === 'lumpSum' ? '구독' : '일시불'
    // The shared document mapper exposes legacy single-method totals as an
    // in-memory explicit amount. Materialize that exact preserved fallback
    // before changing the stored purchase type to two methods.
    if (fields.purchaseType && fields.purchaseType !== original.purchaseType && original[opposite] === undefined
      && original.purchaseType === oppositeType && typeof original.purchaseAmount === 'number'
      && Number.isSafeInteger(original.purchaseAmount) && original.purchaseAmount >= 0) fields[opposite] = original.purchaseAmount
    return { leadId: lead.id, fields }
  })
  assertDerivedMoneyPatches(patches, leads, documents, input)
  return patches
}

function checkedAppointmentChanges(plan: AppointmentPlan, documents: RawImportDocument[], actor: RawImportActor, input: DataPasteInput, now: string) {
  const byId = new Map(documents.map(document => [document.id, document.data]))
  const seen = new Set<string>()
  const forbidden = (): never => { throw new RawImportRequestError(403, 'IMPORT_APPOINTMENT_PROTECTED', '기존 접수 정보와 담당자 권한을 다시 확인해주세요.') }
  if (plan.patches.length + plan.creates.length > maxChanges) throw new RawImportRequestError(413, 'IMPORT_TOO_MANY_CHANGES', '반영할 고객이 너무 많습니다. 자료를 나누어 확인해주세요.')
  const patches: SafeChange[] = plan.patches.map(patch => {
    const old = byId.get(patch.leadId), fields = patch.fields as Data
    if (!old || seen.has(patch.leadId) || !globalRoles.includes(actor.role) && old.managerEmployeeNo !== actor.employeeNo
      || Object.keys(fields).some(key => !['appointmentSourceId', 'appointmentType', 'visitScheduledDate', 'updatedAt'].includes(key))
      || fields.updatedAt !== now || Object.keys(fields).length < 2) return forbidden()
    for (const [key, value] of Object.entries(fields)) {
      if (key === 'updatedAt') continue
      const missing = old[key] === undefined || old[key] === null || old[key] === '' || key === 'appointmentType' && old[key] === '미선택'
      if (!missing || key === 'appointmentType' && !isPartnerAppointmentType(value)
        || key === 'visitScheduledDate' && !isValidDeliveryDate(value)
        || key === 'appointmentSourceId' && (typeof value !== 'string' || !/^[a-z]{3}[0-9]{4}-[a-f0-9]{64}$/.test(value))) return forbidden()
    }
    seen.add(patch.leadId)
    return { leadId: patch.leadId, fields }
  })
  const creates: SafeChange[] = plan.creates.map(creation => {
    const fields = creation.fields as Data
    const source = typeof fields.appointmentSourceId === 'string' ? fields.appointmentSourceId.match(/^([a-z]{3})([0-9]{4})-([a-f0-9]{64})$/) : null
    const row = plan.rows.find(row => row.leadId === creation.leadId && row.action === 'create')
    const monthName = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'][Number(input.period.slice(5)) - 1]
    if (!globalRoles.includes(actor.role) || seen.has(creation.leadId) || byId.has(creation.leadId)
      || Object.keys(fields).some(key => !(APPOINTMENT_CREATE_FIELDS as readonly string[]).includes(key))
      || !source || source[1] !== monthName || source[2] !== input.period.slice(0, 4)
      || creation.leadId !== 'appointment-' + input.period.replace('-', '') + '-' + source[3]
      || !row || !['완료', '취소', '진행중'].includes(String(row.appointmentStatus))
      || !isValidDeliveryDate(fields.registeredAt) || !fields.registeredAt.startsWith(input.period + '-')
      || !isValidDeliveryDate(fields.visitScheduledDate) || !isPartnerAppointmentType(fields.appointmentType)
      || typeof fields.customerName !== 'string' || !fields.customerName || fields.customerName.length > 60
      || maskCustomerName(fields.customerName) !== fields.customerName || typeof fields.phoneLast4 !== 'string' || !/^[0-9]{4}$/.test(fields.phoneLast4)
      || !customerIdentityKey(fields.customerName, fields.phoneLast4)
      || typeof fields.partnerName !== 'string' || !fields.partnerName || fields.partnerName.length > 200 || canonicalPartnerName(fields.partnerName) !== fields.partnerName
      || fields.gender !== '미입력' || fields.deliveryScheduledDate !== null || fields.purchaseType !== '미선택'
      || !['purchaseAmount', 'lumpSumAmount', 'subscriptionAmount', 'manager', 'managerEmployeeNo', 'plannerName', 'billToCode', 'note'].every(key => fields[key] === null)
      || !Array.isArray(fields.memoHistory) || fields.memoHistory.length !== 0
      || fields.createdBy !== actor.uid || fields.updatedBy !== actor.uid || fields.createdAt !== now || fields.updatedAt !== now
      || fields.status !== (row.appointmentStatus === '취소' ? '취소' : '관리중')
      || (row.appointmentStatus === '취소' ? fields.visitState !== '일정취소' : !['방문', '예정', '미정'].includes(String(fields.visitState)))) return forbidden()
    seen.add(creation.leadId)
    return { leadId: creation.leadId, fields }
  })
  return { patches, creates }
}

export async function handleRawImport(request: Request, overrides: Partial<RawImportDependencies> = {}): Promise<Response> {
  if (request.method !== 'POST') return failure(405, 'INVALID_METHOD', '요청 방식을 확인해주세요.')
  const token = request.headers.get('authorization')?.match(/^Bearer ([\w.-]{1,8192})$/i)?.[1]
  if (!token) return failure(401, 'INVALID_AUTH', '다시 로그인한 뒤 확인해주세요.')
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return failure(415, 'INVALID_REQUEST', '붙여넣은 자료를 다시 확인해주세요.')
  const length = request.headers.get('content-length')
  if (length && Number(length) > maxBytes) return failure(413, 'IMPORT_TOO_LARGE', '자료가 너무 큽니다. 4MB 이하로 나누어 붙여넣어주세요.')
  const deps = { ...defaults, ...overrides }
  try {
    let value: unknown
    try {
      const text = await request.text()
      if (Buffer.byteLength(text, 'utf8') > maxBytes) return failure(413, 'IMPORT_TOO_LARGE', '자료가 너무 큽니다. 4MB 이하로 나누어 붙여넣어주세요.')
      value = JSON.parse(text)
    } catch { return failure(400, 'INVALID_REQUEST', '붙여넣은 자료를 다시 확인해주세요.') }
    const payload = parsedRequest(value)
    if (!payload) return failure(400, 'INVALID_REQUEST', '자료 종류, 월, 제목 행을 포함한 붙여넣기 내용을 확인해주세요.')
    const { uid, email } = await deps.verifyToken(token)
    const employeeNo = email.endsWith('@d5.local') ? normalizeLoginId(email.slice(0, -9)) : ''
    if (!employeeNo || !/^[A-Za-z0-9_-]{1,128}$/.test(uid)) return failure(403, 'IMPORT_FORBIDDEN', '직원 계정으로 로그인해주세요.')
    const accessToken = await deps.accessToken(request.headers.get('x-vercel-oidc-token') ?? '')
    const store = deps.store(accessToken)
    const now = deps.now()
    if (!validIso(now)) throw new Error('Invalid server time')
    return await store.transaction(async tx => {
      const profile = await tx.getProfile(uid)
      if (!isRawImportProfile(profile, employeeNo)) throw new RawImportRequestError(403, 'IMPORT_FORBIDDEN', '자료를 반영할 권한이 없습니다.')
      const actor: RawImportActor = { uid, employeeNo, role: profile.role }
      const canManageAll = globalRoles.includes(actor.role)
      if (payload.operation === 'check') {
        const lastImport = await getRawImportUndoSummary(tx, actor)
        return json({ ready: true, scope: canManageAll ? 'all' : 'assigned', ...(lastImport ? { lastImport } : {}) })
      }
      if (payload.operation === 'undo') return json(await undoRawImport(tx, actor, payload.importId, now))
      const autoScope = payload.input.scope === 'detected-month'
      const detected = autoScope ? inferDataPasteScope(payload.input) : null
      const scopeError = detected?.issues.find(issue => issue.blocking)
      if (scopeError || detected && !detected.period) throw new RawImportRequestError(400, 'IMPORT_SCOPE_INVALID', scopeError?.message ?? '자료의 대상 월을 확인할 수 없습니다.')
      const resolvedInput: DataPasteInput = autoScope ? { ...payload.input, period: detected!.period! } : payload.input
      const inputHash = inputHashFor(payload.input)
      const previewAt = payload.operation === 'preview' ? now : payload.previewAt
      if (payload.operation === 'apply' && (Date.parse(now) - Date.parse(previewAt) > confirmationLifetimeMs || Date.parse(previewAt) > Date.parse(now) + 60_000)) {
        throw new RawImportRequestError(409, 'IMPORT_PREVIEW_EXPIRED', '확인한 자료가 오래되었습니다. 다시 미리보기를 확인해주세요.')
      }
      const importId = payload.operation === 'apply' ? sha256(uid + ':' + payload.digest) : null
      if (importId) {
        const previous = await tx.getImport(importId)
        if (previous) {
          if (previous.actorUid !== uid || previous.inputHash !== inputHash || previous.previewAt !== previewAt) {
            throw new RawImportRequestError(409, 'IMPORT_CONFIRMATION_CHANGED', '미리보기와 반영 자료가 다릅니다. 다시 확인해주세요.')
          }
          const head = await tx.getHead(uid)
          const alreadyUndone = previous.undoState === 'undone'
          return json({ changedCount: alreadyUndone ? 0 : previous.changedCount, changedDocumentCount: alreadyUndone ? 0 : previous.changedDocumentCount, publicationCount: alreadyUndone ? 0 : previous.publicationCount, alreadyApplied: true, importId, canUndo: previous.undoVersion === 1 && previous.undoState === 'applied' && head?.importId === importId, ...(alreadyUndone ? { alreadyUndone: true } : {}) })
        }
      }
      const documents = await tx.listLeads()
      const leads = documents.map(({ id, data }) => leadFromDocument(id, data))
      const digest = confirmationFor(actor, inputHash, previewAt, documents)
      if (payload.operation === 'apply' && digest !== payload.digest) throw new RawImportRequestError(409, 'IMPORT_CUSTOMERS_CHANGED', '확인한 뒤 고객 정보가 변경되었습니다. 다시 미리보기를 확인해주세요.')
      const options = { now: previewAt, sourceHash: sha256(payload.input.text), canManageAll, actorEmployeeNo: employeeNo, ...(autoScope ? { validatedScope: 'detected-month' as const } : {}) }
      let plan: AnyPastePlan, patches: SafeChange[] = [], creates: SafeChange[] = [], applyMessage: string | undefined
      if (payload.input.kind === 'appointments') {
        const appointmentPlan = buildAppointmentPastePlan({ ...resolvedInput, kind: 'appointments' }, documents, { ...options, hash: sha256, actorId: uid })
        plan = appointmentPlan
        try { ({ patches, creates } = checkedAppointmentChanges(appointmentPlan, documents, actor, resolvedInput, previewAt)) }
        catch (caught) {
          if (payload.operation !== 'preview' || !(caught instanceof RawImportRequestError)) throw caught
          plan = { ...plan, summary: { ...plan.summary, ready: false } }
          applyMessage = '고객 반영은 별도 확인이 필요합니다.'
        }
      } else {
        const salesInput: RawPasteInput = { ...resolvedInput, kind: payload.input.kind }
        plan = buildRawPastePlan(salesInput, leads, options)
        try { patches = checkedPatches(plan, leads, documents, actor, salesInput) }
        catch (caught) {
          if (payload.operation !== 'preview' || !(caught instanceof RawImportRequestError)) throw caught
          plan = { ...plan, summary: { ...plan.summary, ready: false } }
          applyMessage = '고객 반영은 별도 확인이 필요합니다.'
        }
      }
      if (payload.operation === 'preview') {
        const allowedIdentities = canManageAll ? undefined : new Set(leads.filter(lead => lead.managerEmployeeNo === employeeNo).map(lead => customerIdentityKey(lead.customerName, lead.phoneLast4)))
        const sourceComparison = compareSource(resolvedInput, allowedIdentities ? { allowedIdentities } : undefined)
        return json({ plan: scopedPreview(plan, leads, actor, autoScope ? resolvedInput.period : undefined), sourceComparison, digest, previewAt, ...(applyMessage ? { applyMessage } : {}) })
      }
      if (plan.issues.some(issue => issue.blocking) || !plan.summary.ready) throw new RawImportRequestError(409, 'IMPORT_HAS_ERRORS', '자료의 확인 항목을 수정한 뒤 다시 반영해주세요.')
      if (!patches.length && !creates.length) return json({ changedCount: 0, changedDocumentCount: 0, publicationCount: 0, alreadyApplied: false })
      const changedPartners = new Set([...patches.map(({ leadId }) => canonicalPartnerName(leads.find(lead => lead.id === leadId)!.partnerName)), ...creates.map(({ fields }) => canonicalPartnerName(String(fields.partnerName)))])
      const changed = new Map(patches.map(patch => [patch.leadId, patch.fields]))
      const nextLeads = [...leads.map(lead => changed.has(lead.id) ? { ...lead, ...changed.get(lead.id) } as Lead : lead), ...creates.map(({ leadId, fields }) => leadFromDocument(leadId, fields))]
      // A deterministic ID must still be absent in this transaction. A query
      // match alone is not a substitute for the create precondition.
      await Promise.all(creates.map(async ({ leadId }) => {
        if (await tx.getLead(leadId)) throw new RawImportRequestError(409, 'IMPORT_CUSTOMERS_CHANGED', '같은 접수 정보가 이미 반영되었습니다. 다시 미리보기를 확인해주세요.')
      }))
      const publications = Object.values(PARTNER_ACCOUNTS).filter(partner => changedPartners.has(canonicalPartnerName(partner.partnerName)))
        .map(partner => ({ partnerId: partner.partnerId, publication: buildPartnerPublication(nextLeads, partner.partnerId, now) }))
      // Read publication preconditions before staging any write. Profile and all
      // referral revisions belong to this same serializable transaction.
      await Promise.all(publications.map(async ({ partnerId }) => {
        const previous = await tx.getPublication(partnerId)
        if (typeof previous?.schemaVersion === 'number' && previous.schemaVersion > 2) throw new RawImportRequestError(409, 'IMPORT_PUBLICATION_VERSION', '업체 화면 버전이 변경되었습니다. 새로고침 후 다시 확인해주세요.')
      }))
      const groups = await tx.listCaseGroups()
      const backup = prepareRawImportUndo(tx, importId!, documents, groups, patches, creates)
      await tx.getHead(uid)
      await Promise.all(backup.chunks.map(async chunk => {
        if (await tx.getUndoChunk(chunk.id)) throw new RawImportRequestError(409, 'IMPORT_UNDO_BACKUP_CHANGED', '저장 기록이 변경되었습니다. 다시 내용을 확인해주세요.')
      }))
      for (const patch of patches) tx.updateLead(patch.leadId, patch.fields)
      for (const creation of creates) tx.createLead(creation.leadId, creation.fields)
      for (const { partnerId, publication } of publications) tx.setPublication(partnerId, publication as unknown as Data)
      tx.createImport(importId!, { actorUid: uid, employeeNo, role: actor.role, kind: payload.input.kind, period: resolvedInput.period,
        sourceHash: sha256(payload.input.text), inputHash, previewAt, appliedAt: now, changedCount: plan.summary.updated, changedDocumentCount: patches.length + creates.length, publicationCount: publications.length, ...backup.receipt })
      for (const chunk of backup.chunks) tx.createUndoChunk(chunk.id, chunk.data)
      tx.setHead(uid, { importId, actorUid: uid, appliedAt: now })
      return json({ changedCount: plan.summary.updated, changedDocumentCount: patches.length + creates.length, publicationCount: publications.length, alreadyApplied: false, importId, canUndo: true })
    })
  } catch (error) {
    if (error instanceof RawImportRequestError || error instanceof RawImportUndoError) return failure(error.status, error.code, error.message)
    if (error instanceof CaseSharingIdentityError && error.code === 'INVALID_AUTH') return failure(401, 'INVALID_AUTH', '다시 로그인한 뒤 확인해주세요.')
    if (error instanceof RawImportStoreError && ['ABORTED', 'FAILED_PRECONDITION', 'DOCUMENT_CHANGED'].includes(error.code)) {
      return failure(409, 'IMPORT_CUSTOMERS_CHANGED', '저장 중 고객 정보가 변경되었습니다. 다시 미리보기를 확인해주세요.')
    }
    if (error instanceof RawImportStoreError && error.status === 413) return failure(413, error.code, '반영할 자료가 너무 많습니다. 자료를 나누어 확인해주세요.')
    // Never log source text, request payloads, tokens or customer documents.
    console.error('RAW import service failed', error instanceof RawImportStoreError || error instanceof CaseSharingIdentityError ? error.code : 'IMPORT_SERVICE_ERROR')
    return failure(503, 'IMPORT_SERVICE_ERROR', '자료 반영 서버에 연결할 수 없습니다. 잠시 뒤 다시 시도해주세요.')
  }
}
