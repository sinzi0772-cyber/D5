import assert from 'node:assert/strict'
import { handleRawImport, type RawImportDependencies } from '../server/raw-import/handler'
import { createRawImportStore, type RawImportFields } from '../server/raw-import/firestore'
import { APPOINTMENT_PASTE_HEADERS } from '../src/lib/appointmentPasteImport'
import { parsePartnerPublication } from '../src/lib/partnerPublication'

type Data = Record<string, unknown>
type Document = { name: string; fields: RawImportFields; updateTime: string }
const root = 'projects/d5-partner-desk/databases/(default)/documents'
const now = '2026-12-02T05:00:00.000Z', uid = 'undo-staff', employeeNo = '17838'
const clone = <T>(value: T): T => structuredClone(value)
const wire = (value: unknown): Record<string, unknown> => value === null ? { nullValue: null } : typeof value === 'string' ? { stringValue: value } : typeof value === 'boolean' ? { booleanValue: value } : typeof value === 'number' ? { integerValue: String(value) } : Array.isArray(value) ? { arrayValue: { values: value.map(wire) } } : { mapValue: { fields: fields(value as Data) } }
const fields = (data: Data): RawImportFields => Object.fromEntries(Object.entries(data).map(([key, value]) => [key, wire(value)]))
const decode = (value: Record<string, unknown>): unknown => 'nullValue' in value ? null : 'stringValue' in value ? value.stringValue : 'booleanValue' in value ? value.booleanValue : 'integerValue' in value || 'doubleValue' in value ? Number(value.integerValue ?? value.doubleValue) : 'arrayValue' in value ? ((value.arrayValue as { values?: Record<string, unknown>[] }).values ?? []).map(decode) : fromFields((value.mapValue as { fields?: RawImportFields }).fields ?? {})
const fromFields = (value: RawImportFields): Data => Object.fromEntries(Object.entries(value).map(([key, item]) => [key, decode(item)]))
let records = new Map<string, Document>(), commits = 0, external = 0, serial = 0
let actorUid = uid, actorEmployee = employeeNo
const add = (collection: string, id: string, data: Data) => records.set(root + '/' + collection + '/' + id, { name: root + '/' + collection + '/' + id, fields: fields(data), updateTime: 'revision-' + (++serial) })
const value = (collection: string, id: string) => fromFields(records.get(root + '/' + collection + '/' + id)!.fields)
const document = (id: string) => records.get(root + '/referrals/' + id)!
const profile = () => ({ employeeNo, role: 'admin', active: true, approved: true })
function reset() { records = new Map(); commits = 0; serial = 0; actorUid = uid; actorEmployee = employeeNo; add('profiles', uid, profile()) }
function firestoreReadValue(value: Record<string, unknown>): Record<string, unknown> {
 if (value.mapValue && typeof value.mapValue === 'object') {
  const entries = Object.entries((value.mapValue as { fields?: RawImportFields }).fields ?? {})
  return { mapValue: entries.length ? { fields: Object.fromEntries(entries.map(([key, item]) => [key, firestoreReadValue(item)])) } : {} }
 }
 if (value.arrayValue && typeof value.arrayValue === 'object') {
  const values = (value.arrayValue as { values?: Record<string, unknown>[] }).values ?? []
  return { arrayValue: values.length ? { values: values.map(firestoreReadValue) } : {} }
 }
 return clone(value)
}
const firestoreReadDocument = (document: Document): Document => ({ ...clone(document), fields: Object.fromEntries(Object.entries(document.fields).map(([key, item]) => [key, firestoreReadValue(item)])) })
const fetchMemory: typeof fetch = async (url, init) => {
  const parsed = new URL(String(url)); if (parsed.hostname !== 'firestore.googleapis.com') { external++; throw Error('Network denied') }
  const operation = parsed.pathname.split(':').at(-1), body = JSON.parse(String(init?.body))
  if (operation === 'beginTransaction') return Response.json({ transaction: 'memory' })
  if (operation === 'rollback') return Response.json({})
  if (operation === 'batchGet') return Response.json(body.documents.map((name: string) => records.has(name) ? { found: firestoreReadDocument(records.get(name)!) } : { missing: name }))
  if (operation === 'runQuery') {
    const collection = body.structuredQuery.from[0].collectionId
    return Response.json([...records.values()].filter(row => row.name.startsWith(root + '/' + collection + '/')).map(document => ({ document: firestoreReadDocument(document) })))
  }
  assert.equal(operation, 'commit')
  const next = new Map([...records].map(([name, row]) => [name, clone(row)]))
  for (const write of body.writes) {
    const path = write.update?.name ?? write.delete, previous = next.get(path)
    if (write.currentDocument?.exists === false) assert(!previous)
    if (write.currentDocument?.updateTime) assert.equal(previous?.updateTime, write.currentDocument.updateTime)
    if (write.delete) { assert(previous); next.delete(path); continue }
    const update = write.update
    if (write.updateMask) {
      assert(previous)
      for (const key of write.updateMask.fieldPaths) {
        assert(!key.includes('.'))
        if (Object.prototype.hasOwnProperty.call(update.fields, key)) previous.fields[key] = clone(update.fields[key])
        else delete previous.fields[key]
      }
      previous.updateTime = 'revision-' + (++serial)
    } else next.set(path, { name: path, fields: clone(update.fields), updateTime: 'revision-' + (++serial) })
  }
  records = next; commits++
  return Response.json({ writeResults: body.writes.map(() => ({ updateTime: 'revision-' + serial })), commitTime: now })
}
const deps: RawImportDependencies = { verifyToken: async () => ({ uid: actorUid, email: actorEmployee + '@d5.local' }), accessToken: async () => 'memory', store: () => createRawImportStore('memory', fetchMemory), now: () => now }
const request = (body: unknown) => handleRawImport(new Request('https://d5-partner-desk.vercel.app/api/raw-import', { method: 'POST', headers: { authorization: 'Bearer fake-token', 'content-type': 'application/json' }, body: JSON.stringify(body) }), deps)
const source = (reservation: string) => ['LG전자 플래그십 D5', '직원', '2026-11-03', '2026-11-05', '', '이업종제휴', '소개/(주) 아이니웨딩네트웍스/연결', '', '가나다', '01012341234', '', reservation, '완료', '', '', '', '', '', '']
const input = (reservation: string) => ({ kind: 'appointments', period: '', text: [APPOINTMENT_PASTE_HEADERS, source(reservation)].map(row => row.join('\t')).join('\r\n'), scope: 'detected-month' })
async function save(source: unknown) {
  const preview = await request({ operation: 'preview', input: source }); assert.equal(preview.status, 200, await preview.clone().text())
  const shown = await preview.json(); assert.equal(shown.plan.summary.ready, true, JSON.stringify(shown.plan))
  const body = { operation: 'apply', input: source, digest: shown.digest, previewAt: shown.previewAt }
  const applied = await request(body); assert.equal(applied.status, 200, await applied.clone().text())
  const result = await applied.json(); assert.equal(result.canUndo, true); assert.match(result.importId, /^[a-f0-9]{64}$/)
  return { body, result }
}
async function undo(importId: string, expected = 200) { const response = await request({ operation: 'undo', importId }); assert.equal(response.status, expected, await response.clone().text()); return response.json() }
const baseLead = () => ({ customerName: '가*다', phoneLast4: '1234', registeredAt: '2026-11-03', partnerName: '(주) 아이니웨딩네트웍스', appointmentType: '미선택', status: '구매완료', visitState: '구매완료', gender: '미입력', managerEmployeeNo: employeeNo, purchaseType: '일시불', lumpSumAmount: 234567, note: '기존 수기 메모', memoHistory: [{ id: 'memo', date: '2026-11-04', manager: '담당', content: '기존 기록' }], deliveryScheduledDate: '2026-12-25', updatedAt: '2026-11-10T00:00:00.000Z' })

// True missing fields, nulls, unknown Firestore scalar types and amounts remain exact.
reset(); add('referrals', 'existing', baseLead())
document('existing').fields.updatedAt = { timestampValue: '2026-11-10T00:00:00.000Z' }
document('existing').fields.salesRawPeriods = { mapValue: { fields: { '2026-10': { mapValue: { fields: { unknownLargeInteger: { integerValue: '9007199254740993123' }, nullFact: { nullValue: null } } } } } } }
const before = clone(document('existing').fields), first = await save(input('EXISTING'))
assert.equal(commits, 1)
assert.equal(value('referrals', 'existing').visitState, '구매완료')
const checked = await (await request({ operation: 'check' })).json(); assert.equal(checked.lastImport.importId, first.result.importId); assert.equal(checked.lastImport.canUndo, true)
// Unrelated new records and their present-day publication categories must survive.
add('referrals', 'unrelated', { ...baseLead(), customerName: '다*라', phoneLast4: '9999', status: '관리중', registeredAt: '2026-11-12', note: '다른 직원의 새 기록' })
const unrelated = clone(document('unrelated').fields)
const undone = await undo(first.result.importId)
assert.equal(undone.restoredCount, 1); assert.equal(undone.alreadyUndone, false)
assert.deepEqual(document('existing').fields, before, 'All original touched wire fields and true absences are restored')
assert.deepEqual(document('unrelated').fields, unrelated)
assert.equal(Object.hasOwn(document('existing').fields, 'appointmentSourceId'), false)
assert.equal(Object.hasOwn(document('existing').fields, 'visitScheduledDate'), false)
const publication = value('partnerViews', 'iniwedding'); assert(parsePartnerPublication(publication, 'iniwedding')); assert.equal((publication.months as Data[])[0].customerCount, 2)
const afterUndo = commits; assert.equal((await undo(first.result.importId)).alreadyUndone, true); assert.equal(commits, afterUndo)
const retry = await request(first.body); assert.equal(retry.status, 200); assert.equal((await retry.json()).alreadyUndone, true); assert.equal(commits, afterUndo)
assert.equal((await (await request({ operation: 'check' })).json()).lastImport.canUndo, false)

// New appointment creations are removed only while entirely unchanged and unreferenced.
reset(); const created = await save(input('NEW'))
const createdIds = [...records.keys()].filter(name => name.startsWith(root + '/referrals/')); assert.equal(createdIds.length, 1)
await undo(created.result.importId); assert.equal([...records.keys()].filter(name => name.startsWith(root + '/referrals/')).length, 0)
assert.equal((await (await request(created.body)).json()).alreadyUndone, true)

// A later edit blocks the entire undo and never overwrites the changed note.
reset(); add('referrals', 'existing', baseLead()); const edited = await save(input('EDITED'))
document('existing').fields.note = { stringValue: '저장 이후 다른 직원이 작성' }; document('existing').updateTime = 'later-note'
const beforeRejected = commits; const changed = await undo(edited.result.importId, 409)
assert.equal(changed.code, 'IMPORT_UNDO_CUSTOMERS_CHANGED'); assert.equal(commits, beforeRejected); assert.equal(value('referrals', 'existing').note, '저장 이후 다른 직원이 작성')

// Foreign actor, latest-import requirement, current role/assignment, corrupted backup.
reset(); add('referrals', 'existing', baseLead()); const owned = await save(input('OWNED'))
actorUid = 'another-staff'; add('profiles', actorUid, profile()); assert.equal((await undo(owned.result.importId, 403)).code, 'IMPORT_UNDO_FORBIDDEN'); actorUid = uid
const chunkId = (value('rawImports', owned.result.importId).undoChunkIds as string[])[0]; records.get(root + '/rawImportUndo/' + chunkId)!.fields.payload = { stringValue: 'AAAA' }
assert.equal((await undo(owned.result.importId, 409)).code, 'IMPORT_UNDO_BACKUP_INVALID')
reset(); const earlier = await save(input('EARLIER')), later = await save({ ...input('LATER'), text: input('LATER').text.replaceAll('가나다', '라마바').replaceAll('01012341234', '01056785678') })
assert.equal((await undo(earlier.result.importId, 409)).code, 'IMPORT_UNDO_NOT_LATEST'); await undo(later.result.importId)
assert.equal((await undo(earlier.result.importId, 409)).code, 'IMPORT_UNDO_NOT_LATEST')

// Even a reference added without mutating the newly imported document prevents deletion.
for (const referenceKind of ['lead', 'group']) {
 reset(); const linked = await save(input('LINKED-' + referenceKind)); const id = [...records.values()].find(item => item.name.startsWith(root + '/referrals/'))!.name.split('/').at(-1)!
 if (referenceKind === 'lead') add('referrals', 'referrer', { ...baseLead(), lumpSumSourceId: id })
 else add('caseGroups', 'new-group', { memberIds: [id, 'other'], revision: 1 })
 const currentCommits: number = commits; assert.equal((await undo(linked.result.importId, 409)).code, 'IMPORT_UNDO_LINKED_CUSTOMER'); assert.equal(commits, currentCommits); assert(document(id))
}
assert.equal(external, 0)
console.log('Raw import undo: exact wire/missing-field restore, created deletion, latest actor ownership, idempotency, concurrent edits and linked references, current publication rebuild passed')

// Incoming financial references to UPDATED sources are protected too, even
// when the source document itself and its group guard were never edited.
const cashHeaders = ['주문번호', '고객명', '핸드폰번호', '판매금액', '판매경로1', '판매경로2', '주문확정여부', '주문일자', '원본주문상태']
const cashSource = { kind: 'lumpSum', period: '', scope: 'detected-month', text: [cashHeaders, ['ORDER-1', '가나다', '01012341234', '200000', '고객인증서비스(웨딩)', '웨딩업체연결(수수료지급)', '확정', '2026-11-03', '매출']].map(row => row.join('\t')).join('\r\n') }
const reviewLink = { cashOnly: { reviewedAt: now, partnerName: '(주) 아이니웨딩네트웍스', linkedSource: { leadId: 'existing', caseGroupId: 'review-group', memberIds: ['existing', 'dependent'], cashRoute: { period: '2026-11', sourceHash: 'f'.repeat(64), confirmedAmount: 200000, settlementBasisAmount: 200000 } } } }
for (const reference of [
 { lumpSumSourceId: 'existing' }, { subscriptionSourceId: 'existing' }, { caseBasisLeadId: 'existing' }, { caseMergeMemberIds: ['dependent', 'existing'] },
 { subscriptionSettlementReview: { linkedSource: { leadId: 'existing', memberIds: ['existing'] } } }, { subscriptionSettlementReview: reviewLink },
]) {
 reset(); add('referrals', 'existing', { ...baseLead(), appointmentType: '이업종제휴' }); add('referrals', 'dependent', { ...baseLead(), customerName: '다*라', phoneLast4: '9999', status: '관리중' })
 const saved = await save(cashSource), sourceAfter = clone(document('existing').fields)
 Object.assign(document('dependent').fields, fields(reference)); document('dependent').updateTime = 'new-reference'
 const commitsBefore: number = commits
 assert.equal((await undo(saved.result.importId, 409)).code, 'IMPORT_UNDO_DEPENDENCIES_CHANGED')
 assert.equal(commits, commitsBefore, 'A newly introduced financial dependency never stages any write')
 assert.deepEqual(document('existing').fields, sourceAfter)
}
// An existing dependent's financial changes are blocked, while memo-only
// changes (including its updatedAt) remain untouched and do not stop undo.
for (const change of ['memo', 'amount', 'raw', 'status', 'partner', 'removed-reference']) {
 reset(); add('referrals', 'existing', { ...baseLead(), appointmentType: '이업종제휴' }); add('referrals', 'dependent', { ...baseLead(), customerName: '다*라', phoneLast4: '9999', status: '관리중', subscriptionSettlementReview: reviewLink })
 const saved = await save(input('PREEXISTING-' + change))
 if (change === 'memo') Object.assign(document('dependent').fields, fields({ note: '후속 메모 보존', memoHistory: [{ id: 'later', content: '새 메모', date: '2026-12-02', manager: '담당' }], updatedAt: now }))
 else if (change === 'amount') document('dependent').fields.lumpSumAmount = wire(345678)
 else if (change === 'raw') document('dependent').fields.salesRawPeriods = wire({ '2026-11': { sourceHash: 'new-proof', confirmedAmount: 345678 } })
 else if (change === 'status') document('dependent').fields.status = wire('구매완료')
 else if (change === 'partner') document('dependent').fields.partnerName = wire('다른 제휴업체')
 else delete document('dependent').fields.subscriptionSettlementReview
 document('dependent').updateTime = 'later-dependent-' + change
 const dependentAfter = clone(document('dependent').fields), commitsBefore: number = commits
 const result = await undo(saved.result.importId, change === 'memo' ? 200 : 409)
 if (change !== 'memo') { assert.equal(result.code, 'IMPORT_UNDO_DEPENDENCIES_CHANGED'); assert.equal(commits, commitsBefore) }
 assert.deepEqual(document('dependent').fields, dependentAfter, 'Undo preserves a dependent document exactly')
}
// Consent/roster changes in a dependent's existing case are guarded even if
// its own source pointer and financial fields remain unchanged.
reset(); add('referrals', 'existing', { ...baseLead(), appointmentType: '이업종제휴' }); add('referrals', 'dependent', { ...baseLead(), customerName: '다*라', phoneLast4: '9999', status: '관리중', caseGroupId: 'dependent-group', subscriptionSettlementReview: reviewLink })
add('caseGroups', 'dependent-group', { memberIds: ['dependent'], revision: 1 })
const groupedDependency = await save(input('DEPENDENT-GROUP'))
records.get(root + '/caseGroups/dependent-group')!.fields.revision = wire(2)
const beforeGuardReject: number = commits
assert.equal((await undo(groupedDependency.result.importId, 409)).code, 'IMPORT_UNDO_GROUP_CHANGED'); assert.equal(commits, beforeGuardReject)
console.log('Incoming dependency undo guards: new linked reviews/all reference types, changed financial facts, preserved memo-only edits and dependent case guards passed')
