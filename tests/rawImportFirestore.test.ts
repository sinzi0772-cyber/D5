import assert from 'node:assert/strict'
import { createRawImportStore, RawImportStoreError } from '../server/raw-import/firestore'

type Data = Record<string, unknown>
type Value = Record<string, unknown>
type Fields = Record<string, Value>
const root = 'projects/d5-partner-desk/databases/(default)/documents'
const timestamp = '2026-12-01T08:00:00.123456Z'
const fields = (data: Data): Fields => Object.fromEntries(Object.entries(data).map(([key, value]) => [key, encode(value)]))
function encode(value: unknown): Value {
  if (value === null) return { nullValue: null }
  if (typeof value === 'string') return { stringValue: value }
  if (typeof value === 'boolean') return { booleanValue: value }
  if (typeof value === 'number') return { integerValue: String(value) }
  if (Array.isArray(value)) return { arrayValue: { values: value.map(encode) } }
  return { mapValue: { fields: fields(value as Data) } }
}
function decode(value: Value): unknown {
  if ('mapValue' in value) return data((value.mapValue as { fields: Fields }).fields)
  if ('arrayValue' in value) return ((value.arrayValue as { values?: Value[] }).values ?? []).map(decode)
  if ('integerValue' in value) return Number(value.integerValue)
  return Object.values(value)[0]
}
const data = (value: Fields): Data => Object.fromEntries(Object.entries(value).map(([key, item]) => [key, decode(item)]))
const existing = new Map<string, Fields>([
  [root + '/profiles/staff', fields({ employeeNo: '17838', role: 'manager', active: true })],
  [root + '/referrals/own', fields({ managerEmployeeNo: '17838', lumpSumAmount: 200000, note: '원래 메모', salesRawPeriods: { '2026-10': { untouched: true } } })],
  [root + '/partnerViews/iniwedding', fields({ schemaVersion: 2, partnerId: 'iniwedding' })],
])
let commits = 0, rollbacks = 0, forceAbort = false, beginCount = 0
const calls: { operation: string; body: Data }[] = []
const mockFetch: typeof fetch = async (url, init) => {
  const parsed = new URL(String(url))
  assert.equal(parsed.hostname, 'firestore.googleapis.com')
  assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer unit-test-access-token')
  const operation = parsed.pathname.split(':').at(-1)!, body = JSON.parse(String(init?.body))
  calls.push({ operation, body })
  if (operation === 'beginTransaction') { beginCount++; return Response.json({ transaction: 'transaction-' + beginCount }) }
  if (operation === 'rollback') { rollbacks++; return Response.json({}) }
  assert(body.transaction)
  const document = (name: string) => ({ name, fields: existing.get(name), updateTime: timestamp })
  if (operation === 'batchGet') return Response.json(body.documents.map((name: string) => existing.has(name) ? { found: document(name) } : { missing: name }))
  if (operation === 'runQuery') {
    assert.equal(body.structuredQuery.from[0].collectionId, 'referrals')
    assert.equal(body.structuredQuery.limit, 3001)
    return Response.json([...existing.keys()].filter(name => name.startsWith(root + '/referrals/')).map(name => ({ document: document(name) })))
  }
  assert.equal(operation, 'commit')
  if (forceAbort) return Response.json({ error: { status: 'FAILED_PRECONDITION' } }, { status: 409 })
  for (const write of body.writes) {
    if (existing.has(write.update.name)) {
      assert.equal(write.currentDocument.updateTime, timestamp)
      assert.deepEqual(write.updateMask.fieldPaths, Object.keys(write.update.fields))
      existing.set(write.update.name, { ...existing.get(write.update.name), ...write.update.fields })
    } else {
      assert.deepEqual(write.currentDocument, { exists: false })
      existing.set(write.update.name, write.update.fields)
    }
  }
  commits++
  return Response.json({ writeResults: body.writes.map(() => ({ updateTime: timestamp })) })
}
const store = createRawImportStore('unit-test-access-token', mockFetch)
await store.transaction(async tx => {
  assert.equal((await tx.getProfile('staff'))?.role, 'manager')
  const [lead] = await tx.listLeads()
  assert.equal(lead.id, 'own')
  assert.equal(lead.updateTime, timestamp)
  assert.equal(await tx.getImport('audit'), null)
  await tx.getPublication('iniwedding')
  tx.updateLead('own', { salesRawPeriods: { ...(lead.data.salesRawPeriods as Data), '2026-11': { confirmedAmount: 100000 } }, updatedAt: '2026-12-01T09:00:00.000Z' })
  tx.setPublication('iniwedding', { schemaVersion: 2, partnerId: 'iniwedding' })
  tx.createImport('audit', { changedCount: 1, sourceHash: 'a'.repeat(64) })
  return true
})
assert.equal(commits, 1)
const saved = data(existing.get(root + '/referrals/own')!)
assert.equal(saved.lumpSumAmount, 200000)
assert.equal(saved.note, '원래 메모')
assert.deepEqual((saved.salesRawPeriods as Data)['2026-10'], { untouched: true })
const commit = calls.find(call => call.operation === 'commit')!
assert.equal((commit.body.writes as unknown[]).length, 3)
assert(calls.slice(0, calls.indexOf(commit)).some(call => call.operation === 'runQuery'))
const before = JSON.stringify([...existing])
await assert.rejects(store.transaction(async tx => { await tx.listLeads(); tx.updateLead('own', { note: '금지된 변경' }); }),
  (error: unknown) => error instanceof RawImportStoreError && error.code === 'INVALID_RAW_WRITE')
assert.equal(commits, 1)
assert.equal(JSON.stringify([...existing]), before)
await assert.rejects(store.transaction(async tx => { await tx.listLeads(); tx.updateLead('own', { updatedAt: '2026-12-01T09:00:00.000Z' }); await tx.getProfile('staff') }),
  (error: unknown) => error instanceof RawImportStoreError && error.code === 'READ_AFTER_WRITE')
forceAbort = true
await assert.rejects(store.transaction(async tx => { await tx.listLeads(); tx.updateLead('own', { updatedAt: '2026-12-01T09:00:00.000Z' }) }),
  (error: unknown) => error instanceof RawImportStoreError && error.code === 'FAILED_PRECONDITION')
assert.equal(commits, 1)
assert(rollbacks >= 3)
forceAbort = false
await store.transaction(async tx => {
  assert.equal(await tx.getLead('new-reception'), null)
  tx.createLead('new-reception', { registeredAt: '2026-11-03', appointmentType: '이업종제휴', appointmentSourceId: 'nov2026-' + 'a'.repeat(64), updatedAt: '2026-12-01T09:00:00.000Z' })
})
assert.equal(commits, 2)
assert(existing.has(root + '/referrals/new-reception'))
const createCommit = calls.filter(call => call.operation === 'commit').at(-1)!
const createWrite = (createCommit.body.writes as Data[])[0]
assert.deepEqual(createWrite.currentDocument, { exists: false })
assert(calls.some(call => call.operation === 'batchGet' && (call.body.documents as string[]).includes(root + '/referrals/new-reception')))
await assert.rejects(store.transaction(async tx => { await tx.getLead('new-reception'); tx.createLead('new-reception', { updatedAt: '2026-12-01T09:00:00.000Z' }) }),
  (error: unknown) => error instanceof RawImportStoreError && error.code === 'DOCUMENT_CHANGED')
await store.transaction(async tx => { await tx.listLeads(); tx.updateLead('own', { appointmentType: '이업종제휴', appointmentSourceId: 'nov2026-' + 'b'.repeat(64), visitScheduledDate: '2026-11-05', updatedAt: '2026-12-01T09:00:00.000Z' }) })
assert.equal(commits, 3)
assert.equal(data(existing.get(root + '/referrals/own')!).note, '원래 메모')
console.log('RAW import Firestore: transactional complete snapshot, atomic lead/publication/audit writes, updateTime preconditions, manual/history preservation, forbidden field guard, read-before-write and failed-commit rollback passed')
