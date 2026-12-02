import assert from 'node:assert/strict'
import { handleRawImport, type RawImportDependencies } from '../server/raw-import/handler'
import { RawImportStoreError, type RawImportDocument, type RawImportStore } from '../server/raw-import/firestore'
import { buildRawPastePlan, type RawPasteInput } from '../src/lib/rawPasteImport'
import { leadFromDocument } from '../src/lib/leadDocument'
import { caseBasisFor, financialCaseLeadFor } from '../src/lib/caseBasis'
import { expectedLumpSumRebateFor, subscriptionAmountFor } from '../src/lib/salesFinance'
import { parsePartnerPublication } from '../src/lib/partnerPublication'
import { customerIdentityKey } from '../src/lib/salesRaw'

type Data = Record<string, unknown>
const uid = 'test-staff'
const now = '2026-12-01T09:00:00.000Z'
const revision = '2026-12-01T08:00:00.000Z'
const profile: Data = { employeeNo: '17838', role: 'manager', approved: true, active: true }
let documents: RawImportDocument[] = []
let publications = new Map<string, Data>()
let imports = new Map<string, Data>()
let commits = 0
let reads = 0
const clone = <T,>(value: T): T => structuredClone(value)
let heads = new Map<string, Data>(), undoChunks = new Map<string, Data>()
let caseGroups: RawImportDocument[] = []
const encodeWire = (data: Data): Record<string, Record<string, unknown>> => Object.fromEntries(Object.entries(data).map(([key, value]) => [key, wireValue(value)]))
const wireValue = (value: unknown): Record<string, unknown> => value === null ? { nullValue: null } : typeof value === 'string' ? { stringValue: value } : typeof value === 'boolean' ? { booleanValue: value } : typeof value === 'number' ? { integerValue: String(value) } : Array.isArray(value) ? { arrayValue: { values: value.map(wireValue) } } : { mapValue: { fields: encodeWire(value as Data) } }
const decodeWire = (fields: Record<string, Record<string, unknown>>): Data => Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decodeValue(value)]))
const decodeValue = (value: Record<string, unknown>): unknown => 'nullValue' in value ? null : 'stringValue' in value ? value.stringValue : 'booleanValue' in value ? value.booleanValue : 'integerValue' in value || 'doubleValue' in value ? Number(value.integerValue ?? value.doubleValue) : 'arrayValue' in value ? ((value.arrayValue as { values?: Record<string, unknown>[] }).values ?? []).map(decodeValue) : decodeWire((value.mapValue as { fields?: Record<string, Record<string, unknown>> }).fields ?? {})

const store: RawImportStore = { async transaction(work) {
  const stagedLeads = clone(documents), stagedPublications = new Map(publications), stagedImports = new Map(imports)
  const stagedHeads = new Map(heads), stagedChunks = new Map(undoChunks)
  let changed = false
  const result = await work({
    encodeFields: encodeWire, decodeFields: decodeWire, listCaseGroups: async () => clone(caseGroups),
    getHead: async id => clone(heads.get(id) ?? null), getUndoChunk: async id => clone(undoChunks.get(id) ?? null),
    setHead: (id, fields) => { stagedHeads.set(id, clone(fields)); changed = true },
    createUndoChunk: (id, fields) => { assert(!stagedChunks.has(id)); stagedChunks.set(id, clone(fields)); changed = true },
    updateImport: (id, fields) => { assert(stagedImports.has(id)); stagedImports.set(id, { ...clone(stagedImports.get(id)!), ...clone(fields) }); changed = true },
    restoreLeadFields: (id, fields, keys) => { const row = stagedLeads.find(item => item.id === id)!; for (const key of keys) delete row.data[key]; Object.assign(row.data, decodeWire(fields)); row.updateTime = now + ':' + (commits + 1); changed = true },
    deleteLead: id => { const index = stagedLeads.findIndex(item => item.id === id); assert(index >= 0); stagedLeads.splice(index, 1); changed = true },
    getProfile: async () => clone(profile), getLead: async id => clone(documents.find(document => document.id === id)?.data ?? null), listLeads: async () => { reads++; return clone(documents) },
    getImport: async id => clone(imports.get(id) ?? null), getPublication: async id => clone(publications.get(id) ?? null),
    updateLead: (id, fields) => {
      assert(Object.keys(fields).every(key => ['salesRawPeriods', 'subscriptionRawPeriods', 'updatedAt', 'lumpSumAmount', 'subscriptionAmount', 'purchaseAmount', 'purchaseType'].includes(key)))
      const item = stagedLeads.find(row => row.id === id)!; Object.assign(item.data, clone(fields)); item.updateTime = now + ':' + (commits + 1); changed = true
    },
    createLead: (id, fields) => { assert(!stagedLeads.some(row => row.id === id)); stagedLeads.push({ id, data: clone(fields), updateTime: now + ':' + (commits + 1) }); changed = true },
    setPublication: (id, fields) => { stagedPublications.set(id, clone(fields)); changed = true },
    createImport: (id, fields) => { assert(!stagedImports.has(id)); stagedImports.set(id, clone(fields)); changed = true },
  })
  if (changed) { documents = stagedLeads; publications = stagedPublications; imports = stagedImports; heads = stagedHeads; undoChunks = stagedChunks; commits++ }
  return result
} }
const deps: RawImportDependencies = { verifyToken: async token => { assert.equal(token, 'valid-token'); return { uid, email: '17838@d5.local' } },
  accessToken: async () => 'test-access-token', store: () => store, now: () => now }
function request(body: unknown, headers: Data = {}) {
  return handleRawImport(new Request('https://d5-partner-desk.vercel.app/api/raw-import', { method: 'POST',
    headers: { authorization: 'Bearer valid-token', 'content-type': 'application/json', ...headers } as HeadersInit, body: JSON.stringify(body) }), deps)
}
function seed(id: string, customerName: string, phoneLast4: string, employeeNo = '17838', partnerName = '(주) 아이니웨딩네트웍스') {
  return { id, updateTime: revision, data: { customerName, phoneLast4, registeredAt: '2026-11-01', partnerName,
    appointmentType: '이업종제휴', status: '구매완료', visitState: '방문', gender: '미입력', managerEmployeeNo: employeeNo,
    purchaseType: '일시불', lumpSumAmount: 200000, deliveryScheduledDate: '2026-12-25',
    note: '수기 메모 유지', memoHistory: [{ id: 'memo1', date: '2026-11-02', manager: '김대웅', content: '기존 메모 유지' }],
    salesRawPeriods: { '2026-10': { untouched: 'historical raw field', importedAt: revision } } } }
}
const header = ['주문번호', '고객명', '핸드폰번호', '판매금액', '판매경로1', '판매경로2', '주문확정여부', '주문일자', '원본주문상태', '판매확정일', 'LGE배송요청일']
const sourceRow = (order: string, name: string, phone: string) => [order, name, phone, '100000', '고객인증서비스(웨딩)', '웨딩업체연결(수수료지급)', '확정', '2026-11-03', '매출', '2026-11-03', '2026-12-25']
const input = { kind: 'lumpSum', period: '2026-11', completeMonth: true,
  text: [header, sourceRow('order-1', '가나다', '01012341234'), sourceRow('order-2', '라마바', '01056785678')].map(row => row.join('\t')).join('\n') }

documents = [seed('own', '가*다', '1234'), seed('foreign', '라*바', '5678', '18554')]
assert.equal((await request({ operation: 'check' }, { authorization: '' })).status, 401)
assert.equal((await request({ operation: 'check', fields: { role: 'admin' } })).status, 400)
assert.deepEqual(await (await request({ operation: 'check' })).json(), { ready: true, scope: 'assigned' })
assert.equal(reads, 0, 'Readiness never reads customer documents')
profile.role = 'partner'
assert.equal((await request({ operation: 'check' })).status, 403)
profile.role = 'manager'
const previewResponse = await request({ operation: 'preview', input })
assert.equal(previewResponse.status, 200, await previewResponse.clone().text())
const preview = await previewResponse.json()
assert.equal(commits, 0, 'Preview must not write')
assert.equal(preview.plan.summary.updated, 1, JSON.stringify(preview))
assert.equal(preview.plan.summary.outOfScope, 1)
assert.equal(preview.plan.rows.length, 1, 'Foreign assigned identities are absent from returned preview')
assert.equal(preview.plan.patches, undefined)
assert(!JSON.stringify(preview).includes('01012341234'))
assert(!JSON.stringify(preview).includes('가나다'))
const apply = { operation: 'apply', input, digest: preview.digest, previewAt: preview.previewAt }
const stale = await request({ ...apply, digest: '0'.repeat(64) })
assert.equal(stale.status, 409)
assert.equal(commits, 0)
profile.disabled = true
assert.equal((await request(apply)).status, 403, 'Role approval is checked again on apply')
delete profile.disabled
const ownBefore = clone(documents[0].data), foreignBefore = clone(documents[1].data)
const savedResponse = await request(apply)
assert.equal(savedResponse.status, 200, await savedResponse.clone().text())
const savedBody = await savedResponse.json()
assert.deepEqual({ ...savedBody, importId: undefined, canUndo: undefined }, { changedCount: 1, changedDocumentCount: 1, publicationCount: 1, alreadyApplied: false, importId: undefined, canUndo: undefined })
assert.equal(savedBody.canUndo, true); assert.match(savedBody.importId, /^[a-f0-9]{64}$/)
assert.equal(commits, 1)
for (const key of ['lumpSumAmount', 'note', 'memoHistory', 'deliveryScheduledDate', 'status', 'managerEmployeeNo', 'purchaseType']) {
  assert.deepEqual(documents[0].data[key], ownBefore[key], key + ' must remain unchanged')
}
assert.deepEqual(documents[1].data, foreignBefore, 'Another manager customer must never change')
assert.deepEqual((documents[0].data.salesRawPeriods as Data)['2026-10'], (ownBefore.salesRawPeriods as Data)['2026-10'])
assert(parsePartnerPublication(publications.get('iniwedding'), 'iniwedding'))
assert.equal(publications.get('iniwedding')?.schemaVersion, 2)
assert.equal(imports.size, 1)
const audit = [...imports.values()][0]
assert(!JSON.stringify(audit).includes('가*다') && !JSON.stringify(audit).includes('1234') && !('text' in audit))
const retryResponse = await request(apply)
assert.equal(retryResponse.status, 200)
assert.equal((await retryResponse.json()).alreadyApplied, true)
assert.equal(commits, 1, 'Retry must be idempotent')
const freshPreview = await (await request({ operation: 'preview', input })).json()
assert.equal(freshPreview.plan.summary.updated, 0)
assert.equal(freshPreview.plan.summary.unchanged, 1)
// A different original update makes the old digest stale and cannot overwrite it.
documents[0].updateTime = '2026-12-01T09:05:00.000Z'
const changedInput = { ...input, text: input.text.replaceAll('100000', '300000') }
const staleResponse = await request({ ...apply, input: changedInput })
assert.equal(staleResponse.status, 409)
assert.equal(commits, 1)
assert.equal((await request({ operation: 'apply', input, digest: preview.digest, previewAt: '2026-12-01T07:00:00.000Z' })).status, 409)
const deniedStore: RawImportStore = { transaction: async () => { throw new RawImportStoreError(409, 'ABORTED') } }
assert.equal((await handleRawImport(new Request('https://d5-partner-desk.vercel.app/api/raw-import', {
  method: 'POST', headers: { authorization: 'Bearer valid-token', 'content-type': 'application/json' }, body: JSON.stringify({ operation: 'check' }),
}), { ...deps, store: () => deniedStore })).status, 409)
const ownInput = { ...input, text: [header, sourceRow('order-1', '가나다', '01012341234')].map(row => row.join('\t')).join('\n') } as RawPasteInput
const empty = seed('own', '가*다', '1234')
delete empty.data.lumpSumAmount
empty.data.purchaseType = '미선택'
empty.data.salesRawPeriods = {}
const initial = buildRawPastePlan(ownInput, [leadFromDocument(empty.id, empty.data)], { now, sourceHash: 'a'.repeat(64), actorEmployeeNo: '17838' })
assert.equal(initial.summary.updated, 1)
const derived = { ...empty, data: { ...empty.data, ...initial.patches[0].fields } }
async function previewApply(caseInput: RawPasteInput) {
  const response = await request({ operation: 'preview', input: caseInput })
  assert.equal(response.status, 200, await response.clone().text())
  const shown = await response.json()
  assert(shown.plan.summary.ready, JSON.stringify(shown.plan))
  const applied = await request({ operation: 'apply', input: caseInput, digest: shown.digest, previewAt: shown.previewAt })
  assert.equal(applied.status, 200, await applied.clone().text())
  return applied.json()
}
function reset(next: RawImportDocument[]) { documents = clone(next); publications = new Map(); imports = new Map(); heads = new Map(); undoChunks = new Map(); caseGroups = [] }
reset([derived])
await previewApply({ ...ownInput, text: ownInput.text.replaceAll('100000', '300000') })
assert.equal(documents[0].data.lumpSumAmount, 300000)
assert.equal(expectedLumpSumRebateFor(leadFromDocument('own', documents[0].data)), 6000, 'Refreshed RAW-derived amount updates commission')
assert.equal(documents[0].data.note, '수기 메모 유지')
const cachedTotalMissing = clone(derived)
delete (cachedTotalMissing.data as Data).purchaseAmount
reset([cachedTotalMissing])
await previewApply({ ...ownInput, text: ownInput.text.replace('웨딩업체연결(수수료지급)', '웨딩박람회(내부)') })
assert.equal(documents[0].data.lumpSumAmount, 100000)
assert.equal(documents[0].data.purchaseAmount, 100000, 'Route-only RAW refresh can materialize a missing cached total without a redundant selected amount field')
const legacy = seed('own', '가*다', '1234')
delete legacy.data.lumpSumAmount
legacy.data.salesRawPeriods = {}
Object.assign(legacy.data, { purchaseType: '구독', purchaseAmount: 900000 })
reset([legacy])
await previewApply(ownInput)
assert.equal(documents[0].data.purchaseType, '일시불+구독')
assert.equal(documents[0].data.subscriptionAmount, 900000, 'Materialize exact old other-kind legacy fallback before promotion')
assert.equal(subscriptionAmountFor(leadFromDocument('own', documents[0].data)), 900000, 'Legacy amount survives actual stored-document reload')
const primary = clone(derived), alias = clone(derived)
Object.assign(primary.data, { caseGroupId: 'group', caseBasisLeadId: 'own', lumpSumSourceId: 'own', subscriptionSourceId: 'own' })
alias.id = 'alias'; Object.assign(alias.data, { caseGroupId: 'group', caseBasisLeadId: 'own', lumpSumSourceId: 'own', subscriptionSourceId: 'own' })
reset([primary, alias])
const aliasSaved = await previewApply({ ...ownInput, text: ownInput.text.replaceAll('100000', '300000') })
assert.equal(aliasSaved.changedCount, 1, 'Logical grouped customer count stays one')
assert.equal(aliasSaved.changedDocumentCount, 2)
assert(documents.every(document => document.data.lumpSumAmount === 300000))
const groupMembers = documents.map(document => leadFromDocument(document.id, document.data))
const selection = caseBasisFor(groupMembers)
assert.equal(selection.status, 'resolved')
assert.equal(expectedLumpSumRebateFor(financialCaseLeadFor(selection, groupMembers)!), 6000, 'Validated alias mirror contributes once')
const detailHeader = ['주문번호', '라인', '주문일자', '구매고객명', '구매고객휴대폰번호', '판매금액', '판매경로1', '판매경로2', '주문상태']
const canceledInput = { ...ownInput, text: [detailHeader, ['order-1', '1', '2026-11-03', '가나다', '01012341234', '300000', '고객인증서비스(웨딩)', '웨딩업체연결(수수료지급)', '취소됨']].map(row => row.join('\t')).join('\n') }
await previewApply(canceledInput)
assert(documents.every(document => document.data.lumpSumAmount === 0), 'Derived alias amounts follow canceled source to zero')
const canceledMembers = documents.map(document => leadFromDocument(document.id, document.data))
assert.equal(expectedLumpSumRebateFor(financialCaseLeadFor(caseBasisFor(canceledMembers), canceledMembers)!), 0, 'Canceled group cannot resurrect or double-count commission')
assert(documents.every(document => document.data.note === '수기 메모 유지'))
console.log('RAW import API: staff-only preview/apply, manager scope, original hash confirmation, stale refusal, no preview writes, manual/memo preservation, atomic schema2 publication and idempotent retry passed')

reset([empty])
const autoInput = { ...ownInput, period: '', completeMonth: false, scope: 'detected-month' }
const autoResponse = await request({ operation: 'preview', input: autoInput })
assert.equal(autoResponse.status, 200, await autoResponse.clone().text())
const autoPreview = await autoResponse.json()
assert.equal(autoPreview.plan.summary.detectedPeriod, '2026-11')
assert.equal(autoPreview.plan.summary.updated, 1)
const beforeAuto = commits
assert.equal((await request({ operation: 'apply', input: { ...autoInput, scope: undefined }, digest: autoPreview.digest, previewAt: autoPreview.previewAt })).status, 400)
assert.equal(commits, beforeAuto, 'Changing scope cannot retain the reviewed digest')
const autoSaved = await request({ operation: 'apply', input: autoInput, digest: autoPreview.digest, previewAt: autoPreview.previewAt })
assert.equal(autoSaved.status, 200, await autoSaved.clone().text())
assert.equal([...imports.values()][0].period, '2026-11', 'Receipt records inferred month, not empty client value')
assert.equal(documents[0].data.note, '수기 메모 유지')
const autoBad = { ...autoInput, text: autoInput.text + '\n' + sourceRow('other', '가나다', '01012341234').map(value => value === '2026-11-03' ? '2026-12-03' : value).join('\t') }
assert.equal((await request({ operation: 'preview', input: autoBad })).status, 400)
assert.equal((await request({ operation: 'preview', input: { ...autoInput, completeMonth: true } })).status, 400, 'Automatic mode cannot smuggle a full-month attestation')

// File comparison remains available when a separate customer update exceeds its bound.
profile.role = 'admin'
const bulkRows = Array.from({ length: 451 }, (_, index) => {
  const name = '합성고객' + index, suffix = String(3000 + index)
  return { name, suffix, row: sourceRow('bulk-' + index, name, '0100000' + suffix) }
})
reset(bulkRows.map(({ name, suffix }, index) => seed('bulk-' + index, customerIdentityKey(name, suffix).split('|')[0], suffix)))
const bulkInput = { ...input, text: [header, ...bulkRows.map(item => item.row)].map(row => row.join('\t')).join('\n') }
const beforeBulk = commits
const boundedPreviewResponse = await request({ operation: 'preview', input: bulkInput })
assert.equal(boundedPreviewResponse.status, 200, 'A customer-write guard is not a source comparison failure')
const boundedPreview = await boundedPreviewResponse.json()
assert(boundedPreview.sourceComparison && Array.isArray(boundedPreview.sourceComparison.differences))
assert.equal(boundedPreview.plan.summary.ready, false)
assert.equal(boundedPreview.applyMessage, '고객 반영은 별도 확인이 필요합니다.')
assert.equal(commits, beforeBulk, 'Comparing never writes any customer or source record')
const boundedApply = await request({ operation: 'apply', input: bulkInput, digest: boundedPreview.digest, previewAt: boundedPreview.previewAt })
assert.equal(boundedApply.status, 413, 'The exact same financial-write bound is still enforced on apply')
assert.equal(commits, beforeBulk)
assert(!JSON.stringify(boundedPreview.sourceComparison).includes('0100000'), 'Raw comparison does not publish full original phone values')
console.log('Source comparison API: independent preview result with customer-write guards preserved on apply passed')
