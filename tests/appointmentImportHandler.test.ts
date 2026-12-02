import assert from 'node:assert/strict'
import { handleRawImport, type RawImportDependencies } from '../server/raw-import/handler'
import type { RawImportDocument, RawImportStore } from '../server/raw-import/firestore'
import { APPOINTMENT_PASTE_HEADERS } from '../src/lib/appointmentPasteImport'
import { parsePartnerPublication } from '../src/lib/partnerPublication'

type Data = Record<string, unknown>
const now = '2026-12-01T09:00:00.000Z'
const uid = 'appointment-test-staff', employeeNo = '67890'
let profile: Data = { employeeNo, role: 'admin', active: true, approved: true }
let documents: RawImportDocument[] = []
let publications = new Map<string, Data>(), imports = new Map<string, Data>()
let commits = 0, racedCreation = false
const clone = <T,>(value: T): T => structuredClone(value)
let heads = new Map<string, Data>(), undoChunks = new Map<string, Data>()
let caseGroups: RawImportDocument[] = []
const encodeWire = (data: Data): Record<string, Record<string, unknown>> => Object.fromEntries(Object.entries(data).map(([key, value]) => [key, wireValue(value)]))
const wireValue = (value: unknown): Record<string, unknown> => value === null ? { nullValue: null } : typeof value === 'string' ? { stringValue: value } : typeof value === 'boolean' ? { booleanValue: value } : typeof value === 'number' ? { integerValue: String(value) } : Array.isArray(value) ? { arrayValue: { values: value.map(wireValue) } } : { mapValue: { fields: encodeWire(value as Data) } }
const decodeWire = (fields: Record<string, Record<string, unknown>>): Data => Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decodeValue(value)]))
const decodeValue = (value: Record<string, unknown>): unknown => 'nullValue' in value ? null : 'stringValue' in value ? value.stringValue : 'booleanValue' in value ? value.booleanValue : 'integerValue' in value || 'doubleValue' in value ? Number(value.integerValue ?? value.doubleValue) : 'arrayValue' in value ? ((value.arrayValue as { values?: Record<string, unknown>[] }).values ?? []).map(decodeValue) : decodeWire((value.mapValue as { fields?: Record<string, Record<string, unknown>> }).fields ?? {})

const store: RawImportStore = { async transaction(work) {
  const next = clone(documents), nextPublications = new Map(publications), nextImports = new Map(imports)
  const nextHeads = new Map(heads), nextChunks = new Map(undoChunks)
  let changed = false
  const outcome = await work({
    encodeFields: encodeWire, decodeFields: decodeWire, listCaseGroups: async () => clone(caseGroups),
    getHead: async id => clone(heads.get(id) ?? null), getUndoChunk: async id => clone(undoChunks.get(id) ?? null),
    setHead: (id, fields) => { nextHeads.set(id, clone(fields)); changed = true },
    createUndoChunk: (id, fields) => { assert(!nextChunks.has(id)); nextChunks.set(id, clone(fields)); changed = true },
    updateImport: (id, fields) => { assert(nextImports.has(id)); nextImports.set(id, { ...clone(nextImports.get(id)!), ...clone(fields) }); changed = true },
    restoreLeadFields: (id, fields, keys) => { const row = next.find(item => item.id === id)!; for (const key of keys) delete row.data[key]; Object.assign(row.data, decodeWire(fields)); row.updateTime = now + ':' + (commits + 1); changed = true },
    deleteLead: id => { const index = next.findIndex(item => item.id === id); assert(index >= 0); next.splice(index, 1); changed = true },
    getProfile: async () => clone(profile), listLeads: async () => clone(documents),
    getLead: async id => clone(documents.find(row => row.id === id)?.data ?? (racedCreation ? { registeredAt: '2026-11-03' } : null)),
    getImport: async id => clone(imports.get(id) ?? null), getPublication: async id => clone(publications.get(id) ?? null),
    updateLead: (id, fields) => {
      assert(Object.keys(fields).every(key => ['appointmentSourceId', 'appointmentType', 'visitScheduledDate', 'updatedAt'].includes(key)))
      const row = next.find(row => row.id === id)!; assert(row); row.data = { ...row.data, ...clone(fields) }; row.updateTime = now + ':' + (commits + 1); changed = true
    },
    createLead: (id, fields) => { assert(!next.some(row => row.id === id)); next.push({ id, data: clone(fields), updateTime: now + ':' + (commits + 1) }); changed = true },
    setPublication: (id, data) => { nextPublications.set(id, clone(data)); changed = true },
    createImport: (id, data) => { assert(!nextImports.has(id)); nextImports.set(id, clone(data)); changed = true },
  })
  if (changed) { documents = next; publications = nextPublications; imports = nextImports; heads = nextHeads; undoChunks = nextChunks; commits++ }
  return outcome
} }
const deps: RawImportDependencies = { verifyToken: async () => ({ uid, email: employeeNo + '@d5.local' }), accessToken: async () => 'in-memory-token', store: () => store, now: () => now }
const request = (body: unknown) => handleRawImport(new Request('https://d5-partner-desk.vercel.app/api/raw-import', {
  method: 'POST', headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' }, body: JSON.stringify(body),
}), deps)
function row({ name = '가나다', phone = '01012341234', status = '완료', branch = 'LG전자 플래그십 D5', type = '이업종제휴', reservation = 'BOOK-1', date = '2026-11-03' } = {}) {
  return [branch, '담당', date, '2026-11-05', '', type, '소개/(주) 아이니웨딩네트웍스/연결', '', name, phone, '', reservation, status, '', '', '', '', '', '']
}
const input = (...rows: string[][]) => ({ kind: 'appointments', period: '2026-11', completeMonth: true, text: [APPOINTMENT_PASTE_HEADERS, ...rows].map(values => values.join('\t')).join('\r\n') })
const mixed = input(row(), row({ name: '라마바', phone: '01056785678', status: '취소', reservation: 'BOOK-2' }), row({ branch: 'LG전자 강남', name: '외부점', phone: '01000001111' }), row({ type: '일반상담', name: '일반고객', phone: '01000002222' }))
profile.role = 'manager'
const scoped = await request({ operation: 'preview', input: mixed })
assert.equal(scoped.status, 200)
const scopedBody = await scoped.json()
assert.equal(scopedBody.plan.summary.newCount, 0)
assert.equal(scopedBody.plan.summary.outOfScope, 2)
assert.equal(scopedBody.plan.summary.excluded, 2)
assert.equal(scopedBody.plan.rows.length, 0, 'A manager never receives another/new customer data from a source match')
assert.equal(commits, 0)
profile.role = 'admin'
const shown = await request({ operation: 'preview', input: mixed })
assert.equal(shown.status, 200, await shown.clone().text())
const preview = await shown.json()
assert.equal(preview.plan.summary.newCount, 2)
assert.equal(preview.plan.summary.updated, 2)
assert.equal(preview.plan.summary.excluded, 2)
assert(preview.plan.rows.every((row: Data) => row.action === 'create'))
assert(!('patches' in preview.plan) && !('creates' in preview.plan))
assert(!JSON.stringify(preview).includes('01012341234') && !JSON.stringify(preview).includes('가나다'))
assert.equal(commits, 0)
const apply = { operation: 'apply', input: mixed, digest: preview.digest, previewAt: preview.previewAt }
assert.equal((await request({ ...apply, digest: '0'.repeat(64) })).status, 409)
racedCreation = true
assert.equal((await request(apply)).status, 409, 'Nonexistence is checked again before a deterministic creation')
assert.equal(commits, 0)
racedCreation = false
profile.role = 'manager'
assert.equal((await request(apply)).status, 409, 'Role changes invalidate the preview and cannot retain global creation rights')
profile.role = 'admin'
const saved = await request(apply)
assert.equal(saved.status, 200, await saved.clone().text())
const savedBody = await saved.json()
assert.deepEqual({ ...savedBody, importId: undefined, canUndo: undefined }, { changedCount: 2, changedDocumentCount: 2, publicationCount: 1, alreadyApplied: false, importId: undefined, canUndo: undefined })
assert.equal(savedBody.canUndo, true); assert.match(savedBody.importId, /^[a-f0-9]{64}$/)
assert.equal(documents.length, 2)
const completedAppointment = documents.find(document => document.data.customerName === '가*다')!
const canceledAppointment = documents.find(document => document.data.customerName === '라*바')!
assert.equal(completedAppointment.data.status, '관리중', 'An appointment marked complete never proves a purchase')
assert.equal(completedAppointment.data.visitState, '방문')
assert.equal(canceledAppointment.data.status, '취소')
assert.equal(canceledAppointment.data.visitState, '일정취소')
for (const document of documents) {
  assert.match(document.id, /^appointment-202611-[a-f0-9]{64}$/)
  assert.equal(document.data.purchaseType, '미선택')
  for (const key of ['purchaseAmount', 'lumpSumAmount', 'subscriptionAmount', 'manager', 'managerEmployeeNo', 'note']) assert.equal(document.data[key], null)
  assert.deepEqual(document.data.memoHistory, [])
  assert(!('salesRawPeriods' in document.data) && !('subscriptionRawPeriods' in document.data) && !('caseGroupId' in document.data))
}
assert(parsePartnerPublication(publications.get('iniwedding'), 'iniwedding'))
assert.equal(publications.get('iniwedding')?.schemaVersion, 2)
assert.equal((await (await request(apply)).json()).alreadyApplied, true)
assert.equal(commits, 1)
const repeat = await (await request({ operation: 'preview', input: mixed })).json()
assert.equal(repeat.plan.summary.unchanged, 2)
assert.equal(repeat.plan.summary.updated, 0)
assert.equal(repeat.plan.summary.newCount, 0)
assert.equal(commits, 1)
// Existing metadata fill retains every business, manual and grouped field.
const missing: RawImportDocument = { ...clone(completedAppointment), id: 'existing-reception', data: {
  ...clone(completedAppointment.data), appointmentSourceId: null, appointmentType: '미선택', visitScheduledDate: null,
  manager: '담당 매니저', managerEmployeeNo: employeeNo, status: '구매완료', visitState: '방문', purchaseType: '일시불',
  lumpSumAmount: 234567, purchaseAmount: 234567, note: '수기 메모 보존', memoHistory: [{ id: 'memo', date: '2026-11-04', manager: '담당', content: '기존 메모 보존' }],
  caseGroupId: 'saved-group', caseBasisLeadId: 'existing-reception', lumpSumSourceId: 'existing-reception', subscriptionSourceId: 'existing-reception',
} }
const alias = { ...clone(missing), id: 'group-alias', data: { ...clone(missing.data), customerName: '다*라', phoneLast4: '9999', appointmentType: '이업종제휴', appointmentSourceId: null, visitScheduledDate: '2026-11-05' } }
documents = [missing, alias]; publications = new Map(); imports = new Map(); heads = new Map(); undoChunks = new Map(); profile.role = 'manager'
const original = clone(missing.data), aliasOriginal = clone(alias.data)
const fillPreview = await (await request({ operation: 'preview', input: input(row()) })).json()
assert.equal(fillPreview.plan.summary.updated, 1)
assert.equal(fillPreview.plan.summary.newCount, 0)
const filledResponse = await request({ operation: 'apply', input: input(row()), digest: fillPreview.digest, previewAt: fillPreview.previewAt })
assert.equal(filledResponse.status, 200, await filledResponse.clone().text())
const after = documents.find(document => document.id === 'existing-reception')!.data
for (const key of Object.keys(original).filter(key => !['appointmentSourceId', 'appointmentType', 'visitScheduledDate', 'updatedAt'].includes(key))) assert.deepEqual(after[key], original[key], key + ' changed')
assert.deepEqual(documents.find(document => document.id === 'group-alias')!.data, aliasOriginal)
assert.equal(after.appointmentType, '이업종제휴'); assert.equal(after.visitScheduledDate, '2026-11-05')
assert.match(String(after.appointmentSourceId), /^nov2026-[a-f0-9]{64}$/)
console.log('Appointment import API: global deterministic creation, manager update-only, excluded scopes/types, no purchase inference, preview/apply/version proof, races, atomic schema2 publication, idempotency and immutable existing money/memos/groups passed')

profile.role = 'admin'; documents = []; imports = new Map(); publications = new Map()
const autoInput = { ...input(row()), period: '', completeMonth: false, scope: 'detected-month' }
const autoShown = await request({ operation: 'preview', input: autoInput })
assert.equal(autoShown.status, 200, await autoShown.clone().text())
const autoPreview = await autoShown.json()
assert.equal(autoPreview.plan.summary.detectedPeriod, '2026-11')
assert.equal(autoPreview.plan.summary.newCount, 1)
const autoApply = await request({ operation: 'apply', input: autoInput, digest: autoPreview.digest, previewAt: autoPreview.previewAt })
assert.equal(autoApply.status, 200, await autoApply.clone().text())
assert.match(documents[0].id, /^appointment-202611-/)
assert.equal([...imports.values()][0].period, '2026-11')
assert.equal((await request({ operation: 'preview', input: { ...autoInput, text: input(row(), row({date:'2026-12-03'})).text } })).status, 400)
