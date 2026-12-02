import assert from 'node:assert/strict'
import { leadFromDocument, normalizedLeadStatus } from '../src/lib/leadDocument'
import { parseSeptemberSource } from '../src/lib/septemberSource'

const raw = Object.freeze({ registeredAt: '2026-09-01', customerName: '김*수', phoneLast4: '0023', partnerName: '아이웨딩', gender: '남', status: '계약완료', purchaseType: '일시불', purchaseAmount: 200000, managerEmployeeNo: '0023', note: '직원용 기록', updatedAt: '2026-09-01T01:00:00Z' })
const lead = leadFromDocument('saved-id', raw)
assert.equal(lead.partnerName, '(주)아이패밀리에스씨')
assert.equal(lead.phoneLast4, '0023')
assert.equal(lead.bestCustomerNumber, undefined)
assert.equal(leadFromDocument('id', { bestCustomerNumber: '0023456789' }).bestCustomerNumber, '0023456789')
for (const malformed of [1234567890, '1234', '12345678901', '12345-67890', ' 0123456789']) {
  assert.equal(leadFromDocument('id', { bestCustomerNumber: malformed }).bestCustomerNumber, undefined)
}
assert.equal(lead.managerEmployeeNo, '0023')
assert.equal(lead.status, '구매완료')
assert.equal(lead.lumpSumAmount, 200000)
assert.equal(lead.subscriptionAmount, undefined)
assert.equal(lead.note, raw.note, 'The staff mapper does not pretend to be a partner projection')
assert.equal(leadFromDocument('id', { ...raw, lumpSumAmount: 0 }).lumpSumAmount, 0)
assert.equal(leadFromDocument('id', { ...raw, purchaseType: '일시불+구독' }).lumpSumAmount, undefined)
assert.equal(leadFromDocument('id', { purchaseAmount: Infinity, salesRawPeriods: [] }).purchaseAmount, undefined)
assert.equal(leadFromDocument('id', {}).visitState, '미정')
const manuallyCompletedVisit = leadFromDocument('saved-visit', { ...raw, status: '관리중', visitState: '구매완료' })
assert.equal(manuallyCompletedVisit.visitState, '구매완료', 'Manual visit completion survives a saved-document reload')
assert.equal(manuallyCompletedVisit.status, '관리중', 'Visit completion does not invent a financial customer status')
assert.equal(manuallyCompletedVisit.lumpSumAmount, lead.lumpSumAmount)
assert.equal(manuallyCompletedVisit.note, lead.note)
for (const invalidVisit of ['완료됨', '배송완료', 1, null, {}, []]) assert.equal(leadFromDocument('saved-visit', { ...raw, visitState: invalidVisit }).visitState, '미정')
assert.equal(normalizedLeadStatus('상담마감'), '상담 마감')
assert.equal(normalizedLeadStatus('종결'), '취소')

const history = Object.freeze({ at: '2026-10-13T01:00:00.000Z', by: 'staff-id', reason: 'group-share', previous: Object.freeze({ manager: '수기 담당자', managerEmployeeNo: '0012', purchaseType: '일시불+구독', purchaseAmount: 90, lumpSumAmount: 60, subscriptionAmount: 30, lumpSumSourceId: 'saved-id', subscriptionSourceId: 'other-id' }) })
const sharedDocument = Object.freeze({ ...raw, lumpSumSourceId: 'saved-id', subscriptionSourceId: 'other-id', caseSharingHistory: Object.freeze([history]) })
const sharedBefore = JSON.stringify(sharedDocument)
const sharedLead = leadFromDocument('saved-id', sharedDocument)
assert.equal(sharedLead.lumpSumSourceId, 'saved-id')
assert.equal(sharedLead.subscriptionSourceId, 'other-id')
assert.deepEqual(sharedLead.caseSharingHistory, [history])
assert.notStrictEqual(sharedLead.caseSharingHistory?.[0], history, 'History is copied into a documented allowlist')
assert.notStrictEqual(sharedLead.caseSharingHistory?.[0].previous, history.previous)
assert.equal(JSON.stringify(sharedDocument), sharedBefore)
for (const invalidId of ['', ' ', ' id', 'id ', 'x'.repeat(201), 'source/id', 0, false, {}, []]) {
  const invalidLead = leadFromDocument('saved-id', { ...raw, lumpSumSourceId: invalidId, subscriptionSourceId: invalidId })
  assert.equal(invalidLead.lumpSumSourceId, 'invalid/case-source', 'A bad explicit current source stays detectable instead of becoming an independent purchase')
  assert.equal(invalidLead.subscriptionSourceId, 'invalid/case-source')
}
for (const cleared of [undefined, null]) {
  const clearedLead = leadFromDocument('saved-id', { ...raw, lumpSumSourceId: cleared, subscriptionSourceId: cleared })
  assert.equal(clearedLead.lumpSumSourceId, undefined, 'Legacy missing or intentionally cleared source remains an independent purchase')
  assert.equal(clearedLead.subscriptionSourceId, undefined)
}
assert.equal(leadFromDocument('saved-id', { ...raw, lumpSumSourceId: 'x'.repeat(200) }).lumpSumSourceId?.length, 200)
assert.deepEqual(leadFromDocument('saved-id', { ...raw, caseSharingHistory: [null, { ...history, reason: 'unknown' }, { ...history, previous: [] }, { ...history, by: '' }] }).caseSharingHistory, [])
assert.equal(leadFromDocument('saved-id', { ...raw, caseSharingHistory: {} }).caseSharingHistory, undefined)
const safeHistory = leadFromDocument('saved-id', { ...raw, caseSharingHistory: [{ ...history, extra: 'private', previous: { ...history.previous, lumpSumAmount: 0, subscriptionAmount: -1, subscriptionSourceId: 'invalid/id', privateField: 'private' } }] }).caseSharingHistory![0]
assert.equal(safeHistory.previous.lumpSumAmount, 0, 'History retains an explicitly entered zero')
assert.equal(safeHistory.previous.subscriptionAmount, undefined)
assert.equal(safeHistory.previous.subscriptionSourceId, undefined)
assert.equal('extra' in safeHistory, false)
assert.equal('privateField' in safeHistory.previous, false)

const source = Object.freeze({ sourceId: 'test-001', registeredAt: '2026-09-01', visitScheduledDate: '2026-09-02', appointmentType: '이업종제휴', customerName: '김*수', phoneLast4: '0023', partnerName: '아이웨딩', appointmentStatus: '완료' })
const parsed = parseSeptemberSource({ schemaVersion: 1, sources: [source] })
assert.equal(parsed?.[0].phoneLast4, '0023')
assert.notEqual(parsed?.[0], source, 'The protected document is copied into an explicit allowlist')
assert.equal(parseSeptemberSource({ schemaVersion: 2, sources: [] }), null)
assert.equal(parseSeptemberSource({ schemaVersion: 1, sources: [], extra: true }), null)
assert.equal(parseSeptemberSource({ schemaVersion: 1, sources: [source, source] }), null)
assert.equal(parseSeptemberSource({ schemaVersion: 1, sources: [{ ...source, password: 'synthetic-only' }] }), null)
assert.equal(parseSeptemberSource({ schemaVersion: 1, sources: [{ ...source, phoneLast4: '123' }] }), null)
assert.equal(parseSeptemberSource({ schemaVersion: 1, sources: [{ ...source, visitScheduledDate: '2026-02-30' }] }), null)
assert.deepEqual(parseSeptemberSource({ schemaVersion: 1, sources: [] }), [])
console.log('leadDocument and protected source tests passed')

const deliveryFacts = { period: '2026-11', sourceHash: 'verified-source', deliveryItemCount: 3, deliveryCompletedItemCount: 2, confirmedAmount: 123, privateOriginalField: 'retained' }
const deliveryDocument = Object.freeze({ salesRawPeriods: Object.freeze({ '2026-11': Object.freeze(deliveryFacts) }), subscriptionRawPeriods: { '2026-11': { ...deliveryFacts } } })
const beforeDeliveryDocument = JSON.stringify(deliveryDocument)
assert.deepEqual(leadFromDocument('delivery', deliveryDocument).salesRawPeriods!['2026-11'], deliveryFacts)
assert.equal(leadFromDocument('delivery', deliveryDocument).subscriptionRawPeriods!['2026-11'].deliveryCompletedItemCount, 2)
for (const malformed of [{ deliveryItemCount: 1, deliveryCompletedItemCount: 2 }, { deliveryItemCount: -1, deliveryCompletedItemCount: 0 }, { deliveryItemCount: 1.5, deliveryCompletedItemCount: 1 }, { deliveryItemCount: 3 }, { deliveryCompletedItemCount: 1 }, { deliveryItemCount: '3', deliveryCompletedItemCount: 1 }]) {
  const { deliveryItemCount: _count, deliveryCompletedItemCount: _completed, ...legacyFacts } = deliveryFacts
  const mapped = leadFromDocument('invalid-delivery', { salesRawPeriods: { '2026-11': { ...legacyFacts, ...malformed } } }).salesRawPeriods!['2026-11']
  assert.deepEqual(mapped, legacyFacts, 'Malformed optional delivery evidence is discarded without altering existing monetary/source facts')
}
assert.equal(JSON.stringify(deliveryDocument), beforeDeliveryDocument, 'Frozen input metadata is never mutated')
console.log('Optional delivery counter decoding and legacy preservation passed')
