import { createHash } from 'node:crypto'
import { brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib'
import type { RawImportActor, RawImportDocument, RawImportFields, RawImportTransaction } from './firestore'
import { leadFromDocument } from '../../src/lib/leadDocument'
import { buildPartnerPublication } from '../../src/lib/partnerPublication'
import { PARTNER_ACCOUNTS } from '../../src/lib/partnerIdentity'
import { canonicalPartnerName } from '../../src/lib/partners'

type Data = Record<string, unknown>
type Change = { leadId: string; fields: Data }
type Entry = { leadId: string; action: 'update' | 'create'; fieldNames: string[]; before: RawImportFields; afterHash: string }
type Guard = { id: string; hash: string }
type Payload = { version: 1; entries: Entry[]; caseGuards: Guard[]; incomingDependencies: Guard[] }
export interface RawImportUndoSummary { importId: string; kind: string; period: string; appliedAt: string; changedCount: number; canUndo: boolean }
export class RawImportUndoError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); this.name = 'RawImportUndoError' }
}
const record = (value: unknown): value is Data => value !== null && typeof value === 'object' && !Array.isArray(value)
const globalRoles = ['admin', 'store_manager', 'assistant_manager']
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const validId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(value)
const validHash = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value)
const fail = (code: string, message = '원복 자료를 확인하지 못했습니다. 새로고침 후 다시 확인해주세요.'): never => { throw new RawImportUndoError(409, code, message) }
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable)
  if (record(value)) return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]))
  return value
}
function canonicalWireFields(fields: RawImportFields): RawImportFields {
  return Object.fromEntries(Object.keys(fields).sort().map(key => [key, canonicalWireValue(fields[key])]))
}
function canonicalWireValue(value: Record<string, unknown>): Record<string, unknown> {
  if (record(value.mapValue)) return { mapValue: { fields: canonicalWireFields(record(value.mapValue.fields) ? value.mapValue.fields as RawImportFields : {}) } }
  if (record(value.arrayValue)) return { arrayValue: { values: (Array.isArray(value.arrayValue.values) ? value.arrayValue.values : []).map(item => canonicalWireValue(item as Record<string, unknown>)) } }
  return stable(value) as Record<string, unknown>
}
// Firestore omits empty protobuf container members on reads. Their semantic
// value is unchanged; normalize only the fingerprint, never the saved backup.
const fingerprint = (fields: RawImportFields) => hash(JSON.stringify(canonicalWireFields(fields)))
const fieldsFor = (tx: RawImportTransaction, document: RawImportDocument) => document.fields ?? tx.encodeFields(document.data)
const allowedFields = ['salesRawPeriods', 'subscriptionRawPeriods', 'updatedAt', 'lumpSumAmount', 'subscriptionAmount', 'purchaseAmount', 'purchaseType', 'appointmentSourceId', 'appointmentType', 'visitScheduledDate']

const financialReferenceFields = ['lumpSumSourceId', 'subscriptionSourceId', 'caseBasisLeadId', 'caseMergeMemberIds', 'subscriptionSettlementReview'] as const
const financialDependencyFields = ['registeredAt', 'partnerName', 'appointmentType', 'billToCode', 'lgeSubchannel', 'status', 'purchaseType', 'purchaseAmount', 'lumpSumAmount', 'subscriptionAmount', 'salesRawPeriods', 'subscriptionRawPeriods', 'subscriptionSettlementReview', 'salesRouteCorrections', 'lumpSumSourceId', 'subscriptionSourceId', 'caseGroupId', 'caseBasisLeadId', 'caseMergeMemberIds', 'deliveryScheduledDate'] as const
function incomingFinancialDependencies(tx: RawImportTransaction, documents: RawImportDocument[], affectedIds: Set<string>) {
  return documents.filter(document => !affectedIds.has(document.id) && financialReferenceFields.some(key => referencesAny(document.data[key], affectedIds)))
    .map(document => {
      const wire = fieldsFor(tx, document), relevant: RawImportFields = {}
      for (const key of financialDependencyFields) if (Object.prototype.hasOwnProperty.call(wire, key)) relevant[key] = wire[key]
      return { document, guard: { id: document.id, hash: fingerprint(relevant) } }
    }).sort((left, right) => left.guard.id.localeCompare(right.guard.id, 'en'))
}
function referencedCaseGroups(value: unknown, ids: Set<string>): void {
  if (Array.isArray(value)) { for (const entry of value) referencedCaseGroups(entry, ids); return }
  if (!record(value)) return
  for (const [key, entry] of Object.entries(value)) {
    if (key === 'caseGroupId' && validId(entry)) ids.add(entry)
    else referencedCaseGroups(entry, ids)
  }
}

export function prepareRawImportUndo(tx: RawImportTransaction, importId: string, documents: RawImportDocument[], groups: RawImportDocument[], patches: Change[], creates: Change[]) {
  const byId = new Map(documents.map(document => [document.id, document]))
  const affectedGroups = new Set<string>()
  const entries: Entry[] = patches.map(({ leadId, fields }) => {
    const document = byId.get(leadId)
    if (!document) return fail('IMPORT_UNDO_BACKUP_INVALID')
    const fieldNames = Object.keys(fields)
    if (!fieldNames.length || fieldNames.some(key => !allowedFields.includes(key))) return fail('IMPORT_UNDO_BACKUP_INVALID')
    const original = fieldsFor(tx, document), before: RawImportFields = {}
    for (const key of fieldNames) if (Object.prototype.hasOwnProperty.call(original, key)) before[key] = original[key]
    if (typeof document.data.caseGroupId === 'string' && document.data.caseGroupId) affectedGroups.add(document.data.caseGroupId)
    return { leadId, action: 'update', fieldNames, before, afterHash: fingerprint({ ...original, ...tx.encodeFields(fields) }) }
  })
  for (const { leadId, fields } of creates) entries.push({ leadId, action: 'create', fieldNames: [], before: {}, afterHash: fingerprint(tx.encodeFields(fields)) })
  if (!entries.length || entries.length > 450 || new Set(entries.map(entry => entry.leadId)).size !== entries.length) return fail('IMPORT_UNDO_BACKUP_INVALID')
  const incoming = incomingFinancialDependencies(tx, documents, new Set(entries.map(entry => entry.leadId)))
  for (const dependency of incoming) {
    if (validId(dependency.document.data.caseGroupId)) affectedGroups.add(dependency.document.data.caseGroupId)
    referencedCaseGroups(dependency.document.data.subscriptionSettlementReview, affectedGroups)
  }
  const incomingDependencies = incoming.map(dependency => dependency.guard)
  const caseGuards: Guard[] = [...affectedGroups].map(id => {
    const group = groups.find(item => item.id === id)
    // Missing guards are recorded too, so creating a guard later prevents undo.
    return { id, hash: group ? fingerprint(fieldsFor(tx, group)) : hash('missing') }
  })
  const plain = Buffer.from(JSON.stringify({ version: 1, entries, caseGuards, incomingDependencies } satisfies Payload))
  if (plain.byteLength > 16_000_000) throw new RawImportUndoError(413, 'IMPORT_UNDO_TOO_LARGE', '원복에 필요한 자료가 너무 큽니다. 자료를 나누어 저장해주세요.')
  const encoded = brotliCompressSync(plain, { params: { [constants.BROTLI_PARAM_QUALITY]: 4 } }).toString('base64')
  const chunks: { id: string; data: Data }[] = []
  for (let offset = 0; offset < encoded.length; offset += 500_000) {
    const index = chunks.length
    chunks.push({ id: hash(importId + ':undo:' + index), data: { importId, index, payload: encoded.slice(offset, offset + 500_000) } })
  }
  if (chunks.length > 24) throw new RawImportUndoError(413, 'IMPORT_UNDO_TOO_LARGE', '원복에 필요한 자료가 너무 큽니다. 자료를 나누어 저장해주세요.')
  return { chunks, receipt: { undoVersion: 1, undoState: 'applied', undoChunkIds: chunks.map(chunk => chunk.id), undoPayloadHash: hash(encoded) } }
}

function safeSummary(importId: string, receipt: Data): RawImportUndoSummary | null {
  if (!validHash(importId) || !['lumpSum', 'subscription', 'appointments'].includes(String(receipt.kind)) || typeof receipt.period !== 'string'
    || !/^\d{4}-(0[1-9]|1[0-2])$/.test(receipt.period) || typeof receipt.appliedAt !== 'string' || !Number.isFinite(Date.parse(receipt.appliedAt))
    || typeof receipt.changedCount !== 'number' || !Number.isSafeInteger(receipt.changedCount) || receipt.changedCount < 1) return null
  return { importId, kind: String(receipt.kind), period: receipt.period, appliedAt: receipt.appliedAt, changedCount: receipt.changedCount, canUndo: receipt.undoVersion === 1 && receipt.undoState === 'applied' }
}
export async function getRawImportUndoSummary(tx: RawImportTransaction, actor: RawImportActor): Promise<RawImportUndoSummary | null> {
  const head = await tx.getHead(actor.uid)
  if (!head || head.actorUid !== actor.uid || !validHash(head.importId)) return null
  const receipt = await tx.getImport(head.importId)
  if (!receipt || receipt.actorUid !== actor.uid) return null
  return safeSummary(head.importId, receipt)
}

async function readPayload(tx: RawImportTransaction, importId: string, receipt: Data): Promise<Payload> {
  if (receipt.undoVersion !== 1 || !Array.isArray(receipt.undoChunkIds) || !receipt.undoChunkIds.length || receipt.undoChunkIds.length > 24
    || receipt.undoChunkIds.some(id => !validHash(id)) || !validHash(receipt.undoPayloadHash)) return fail('IMPORT_UNDO_UNAVAILABLE', '이전에 저장된 자료에는 원복 기록이 없습니다.')
  const parts = await Promise.all(receipt.undoChunkIds.map(async (id, index) => {
    const chunk = await tx.getUndoChunk(String(id))
    if (!chunk || chunk.importId !== importId || chunk.index !== index || typeof chunk.payload !== 'string' || chunk.payload.length > 500_000
      || !/^[A-Za-z0-9+/=]*$/.test(chunk.payload)) return fail('IMPORT_UNDO_BACKUP_INVALID')
    return chunk.payload
  }))
  const encoded = parts.join('')
  if (hash(encoded) !== receipt.undoPayloadHash) return fail('IMPORT_UNDO_BACKUP_INVALID')
  let parsed: unknown
  try { parsed = JSON.parse(brotliDecompressSync(Buffer.from(encoded, 'base64'), { maxOutputLength: 16_000_000 }).toString('utf8')) } catch { return fail('IMPORT_UNDO_BACKUP_INVALID') }
  if (!record(parsed) || parsed.version !== 1 || !Array.isArray(parsed.entries) || !parsed.entries.length || parsed.entries.length > 450
    || !Array.isArray(parsed.caseGuards) || parsed.caseGuards.length > 3000 || !Array.isArray(parsed.incomingDependencies) || parsed.incomingDependencies.length > 3000) return fail('IMPORT_UNDO_BACKUP_INVALID')
  for (const entry of parsed.entries) if (!record(entry) || !validId(entry.leadId) || !['create', 'update'].includes(String(entry.action)) || !Array.isArray(entry.fieldNames)
    || entry.fieldNames.some(key => typeof key !== 'string' || !allowedFields.includes(key)) || new Set(entry.fieldNames).size !== entry.fieldNames.length
    || !record(entry.before) || Object.keys(entry.before).some(key => !(entry.fieldNames as unknown[]).includes(key)) || !validHash(entry.afterHash)
    || entry.action === 'update' && !entry.fieldNames.length || entry.action === 'create' && (entry.fieldNames.length || Object.keys(entry.before).length)) return fail('IMPORT_UNDO_BACKUP_INVALID')
  if (new Set(parsed.entries.map(entry => (entry as Data).leadId)).size !== parsed.entries.length) return fail('IMPORT_UNDO_BACKUP_INVALID')
  for (const guards of [parsed.caseGuards, parsed.incomingDependencies]) {
    for (const guard of guards) if (!record(guard) || !validId(guard.id) || !validHash(guard.hash)) return fail('IMPORT_UNDO_BACKUP_INVALID')
    if (new Set(guards.map(guard => (guard as Data).id)).size !== guards.length) return fail('IMPORT_UNDO_BACKUP_INVALID')
  }
  return parsed as unknown as Payload
}
function referencesAny(value: unknown, ids: Set<string>): boolean {
  if (typeof value === 'string') return ids.has(value)
  if (Array.isArray(value)) return value.some(item => referencesAny(item, ids))
  return record(value) && Object.values(value).some(item => referencesAny(item, ids))
}

export async function undoRawImport(tx: RawImportTransaction, actor: RawImportActor, importId: string, now: string) {
  const receipt = await tx.getImport(importId)
  if (!receipt || receipt.actorUid !== actor.uid || receipt.employeeNo !== actor.employeeNo) throw new RawImportUndoError(403, 'IMPORT_UNDO_FORBIDDEN', '직접 저장한 자료만 원복할 수 있습니다.')
  const summary = safeSummary(importId, receipt)
  if (!summary) return fail('IMPORT_UNDO_BACKUP_INVALID')
  if (receipt.undoState === 'undone') return { importId, restoredCount: summary.changedCount, changedDocumentCount: 0, publicationCount: 0, alreadyUndone: true }
  const head = await tx.getHead(actor.uid)
  if (!head || head.actorUid !== actor.uid || head.importId !== importId) return fail('IMPORT_UNDO_NOT_LATEST', '가장 최근에 저장한 자료만 원복할 수 있습니다.')
  if (receipt.undoState !== 'applied') return fail('IMPORT_UNDO_UNAVAILABLE', '원복할 수 있는 저장 기록이 없습니다.')
  const payload = await readPayload(tx, importId, receipt)
  const [documents, groups] = await Promise.all([tx.listLeads(), tx.listCaseGroups()])
  const byId = new Map(documents.map(document => [document.id, document]))
  const currentDependencies = incomingFinancialDependencies(tx, documents, new Set(payload.entries.map(entry => entry.leadId))).map(dependency => dependency.guard)
  const global = globalRoles.includes(actor.role)
  const deletedIds = new Set(payload.entries.filter(entry => entry.action === 'create').map(entry => entry.leadId))
  const changedPartners = new Set<string>()
  const restored = new Map<string, Data>()
  for (const entry of payload.entries) {
    const current = byId.get(entry.leadId)
    if (!current || fingerprint(fieldsFor(tx, current)) !== entry.afterHash) return fail('IMPORT_UNDO_CUSTOMERS_CHANGED', '저장 이후 고객 정보가 변경되어 원복할 수 없습니다. 변경한 내용을 먼저 확인해주세요.')
    if (!global && (entry.action === 'create' || current.data.managerEmployeeNo !== actor.employeeNo)) throw new RawImportUndoError(403, 'IMPORT_UNDO_FORBIDDEN', '현재 담당 고객의 저장 내용만 원복할 수 있습니다.')
    changedPartners.add(canonicalPartnerName(String(current.data.partnerName ?? '')))
    if (entry.action === 'create') {
      if (current.data.caseGroupId || current.data.caseBasisLeadId || current.data.lumpSumSourceId || current.data.subscriptionSourceId) return fail('IMPORT_UNDO_LINKED_CUSTOMER', '저장한 신규 고객에 연결 관계가 생겨 원복할 수 없습니다.')
    } else {
      const next = { ...current.data }
      for (const key of entry.fieldNames) delete next[key]
      Object.assign(next, tx.decodeFields(entry.before)); restored.set(entry.leadId, next)
    }
  }
  if (deletedIds.size && (documents.some(document => !deletedIds.has(document.id) && referencesAny(document.data, deletedIds))
    || groups.some(group => referencesAny(group.data, deletedIds)))) return fail('IMPORT_UNDO_LINKED_CUSTOMER', '신규 고객을 다른 고객이나 묶음에서 사용하고 있어 원복할 수 없습니다.')
  if (JSON.stringify(currentDependencies) !== JSON.stringify(payload.incomingDependencies)) return fail('IMPORT_UNDO_DEPENDENCIES_CHANGED', '저장 이후 다른 고객의 구매·정산 연결이 바뀌어 원복할 수 없습니다.')
  for (const guard of payload.caseGuards) {
    const current = groups.find(group => group.id === guard.id)
    if ((current ? fingerprint(fieldsFor(tx, current)) : hash('missing')) !== guard.hash) return fail('IMPORT_UNDO_GROUP_CHANGED', '저장 이후 묶음 관계가 변경되어 원복할 수 없습니다.')
  }
  const nextLeads = documents.filter(document => !deletedIds.has(document.id)).map(document => leadFromDocument(document.id, restored.get(document.id) ?? document.data))
  const publications = Object.values(PARTNER_ACCOUNTS).filter(partner => changedPartners.has(canonicalPartnerName(partner.partnerName)))
    .map(partner => ({ partnerId: partner.partnerId, data: buildPartnerPublication(nextLeads, partner.partnerId, now) as unknown as Data }))
  await Promise.all(publications.map(async ({ partnerId }) => {
    const previous = await tx.getPublication(partnerId)
    if (typeof previous?.schemaVersion === 'number' && previous.schemaVersion > 2) return fail('IMPORT_PUBLICATION_VERSION', '업체 화면 버전이 변경되었습니다. 새로고침 후 다시 확인해주세요.')
  }))
  for (const entry of payload.entries) {
    if (entry.action === 'create') tx.deleteLead(entry.leadId)
    else tx.restoreLeadFields(entry.leadId, entry.before, entry.fieldNames)
  }
  for (const publication of publications) tx.setPublication(publication.partnerId, publication.data)
  tx.updateImport(importId, { undoState: 'undone', undoneAt: now, undoneBy: actor.uid })
  tx.setHead(actor.uid, { importId, actorUid: actor.uid, appliedAt: receipt.appliedAt, undoneAt: now })
  return { importId, restoredCount: summary.changedCount, changedDocumentCount: payload.entries.length, publicationCount: publications.length, alreadyUndone: false }
}
