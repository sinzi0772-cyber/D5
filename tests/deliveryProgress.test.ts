import assert from 'node:assert/strict'
import type { Lead, SalesRawPeriod } from '../src/types'
import { caseBasisFor } from '../src/lib/caseBasis'
import { deliveryProgressFor, deliveryProgressForCase } from '../src/lib/deliveryProgress'

const period = (changes: Partial<SalesRawPeriod> = {}): SalesRawPeriod => ({
  period: '2026-11', sourceHash: 'verified-fixture', importedAt: '2026-12-02T01:00:00.000Z',
  orderCount: 1, confirmedOrderCount: 1, reservedOrderCount: 0, confirmedAmount: 100000,
  reservedAmount: 0, eligibleConfirmedAmount: 100000, eligibleReservedAmount: 0, returnAmount: 0,
  deliveryItemCount: 2, deliveryCompletedItemCount: 2, ...changes,
})
const lead = (id: string, changes: Partial<Lead> = {}): Lead => ({
  id, registeredAt: '2026-11-01', updatedAt: '2026-12-02T01:00:00.000Z', customerName: '김**', phoneLast4: '1234',
  gender: '미입력', partnerName: '아이웨딩', appointmentType: '이업종제휴', status: '구매완료', visitState: '방문',
  purchaseType: '일시불', lumpSumAmount: 100000, salesRawPeriods: { '2026-11': period() }, ...changes,
})

assert.equal(deliveryProgressFor(lead('a')), '배송완료')
assert.equal(deliveryProgressFor(lead('a', { status: '관리중' })), '배송완료', 'Source delivery is independent of CRM outcome')
for (const status of ['취소', '상담 마감'] as const) assert.equal(deliveryProgressFor(lead('a', { status })), undefined)
assert.equal(deliveryProgressFor(lead('a', { salesRawPeriods: { '2026-11': period({ deliveryCompletedItemCount: 1 }) } })), '일부 배송완료')
assert.equal(deliveryProgressFor(lead('a', { salesRawPeriods: { '2026-11': period({ deliveryCompletedItemCount: 0 }) } })), '배송 확인 중')
for (const changed of [
  { deliveryItemCount: undefined, deliveryCompletedItemCount: undefined },
  { deliveryItemCount: 0, deliveryCompletedItemCount: 0 },
  { deliveryItemCount: 1, deliveryCompletedItemCount: 2 },
  { deliveryItemCount: 2, deliveryCompletedItemCount: -1 },
  { deliveryItemCount: 2.5, deliveryCompletedItemCount: 2 },
]) assert.equal(deliveryProgressFor(lead('a', { salesRawPeriods: { '2026-11': period(changed) } })), undefined)
assert.equal(deliveryProgressFor(lead('a', { salesRawPeriods: undefined, deliveryScheduledDate: '2020-01-01' })), undefined, 'Past schedule and purchased status do not prove delivery')
assert.equal(deliveryProgressFor(lead('a', { salesRawPeriods: { '2026-11': period({ completedStatuses: ['매출', '배송완료'], deliveryItemCount: undefined, deliveryCompletedItemCount: undefined }) } })), undefined, 'Policy lists are not observed evidence')
assert.equal(deliveryProgressFor(lead('a', { purchaseType: '일시불+구독', subscriptionAmount: 200000 })), '일부 배송완료', 'Unknown manual second method prevents full delivery')
assert.equal(deliveryProgressFor(lead('a', { salesRawPeriods: { '2026-11': period(), '2026-10': period({ period: '2026-10', deliveryItemCount: undefined, deliveryCompletedItemCount: undefined }) } })), '일부 배송완료')
const canceled = period({ orderCount: 0, confirmedOrderCount: 0, confirmedAmount: 0, eligibleConfirmedAmount: 0, cancelledOrderCount: 1, deliveryItemCount: 0, deliveryCompletedItemCount: 0 })
assert.equal(deliveryProgressFor(lead('a', { salesRawPeriods: { '2026-11': canceled } })), undefined, 'Retained manual amount does not restore canceled-only order')
assert.equal(deliveryProgressFor(lead('a', { lumpSumSourceId: 'other' })), undefined)
assert.equal(deliveryProgressFor(lead('a', { caseBasisLeadId: 'other' })), undefined)

const basis = lead('a', { caseGroupId: 'group', caseBasisLeadId: 'a' })
const alias = lead('b', { caseGroupId: 'group', caseBasisLeadId: 'a', lumpSumSourceId: 'a', salesRawPeriods: undefined })
const group = [basis, alias]
assert.equal(deliveryProgressForCase(caseBasisFor(group), group), '배송완료')
assert.equal(deliveryProgressForCase({ status: 'unresolved', candidates: group, reason: '확인 필요' }, group), undefined)
const foreignAlias = { ...alias, partnerName: '(주)다이렉트컴즈' }
assert.equal(deliveryProgressForCase({ status: 'resolved', basis: foreignAlias, candidates: [foreignAlias], reason: '' }, [basis, foreignAlias]), undefined, 'Foreign source cannot lend delivery proof')
const merged = group.map(member => ({ ...member, caseMergeMemberIds: ['a', 'b'] }))
assert.equal(deliveryProgressForCase(caseBasisFor(merged), merged), '배송완료', 'Aliases in consented merge contribute once')
const independent = [basis, lead('b', { caseGroupId: 'group', caseBasisLeadId: 'a', caseMergeMemberIds: ['a', 'b'], salesRawPeriods: { '2026-11': period({ deliveryCompletedItemCount: 1 }) } })].map(member => ({ ...member, caseMergeMemberIds: ['a', 'b'] }))
assert.equal(deliveryProgressForCase(caseBasisFor(independent), independent), '일부 배송완료')
const noConsent = independent.map(member => ({ ...member, caseMergeMemberIds: undefined }))
assert.equal(deliveryProgressForCase(caseBasisFor(noConsent), noConsent), '배송완료', 'Nonmerged case uses chosen basis only')
const missingBasisSubscription = lead('missing-basis-subscription', {
  purchaseType: '일시불+구독', subscriptionAmount: 0,
  subscriptionRawPeriods: { '2026-11': {
    period: '2026-11', sourceHash: 'verified-subscription-fixture', importedAt: '2026-12-02T01:00:00.000Z',
    itemCount: 1, confirmedItemCount: 1, pendingItemCount: 0, confirmedBasisAmount: 0, pendingBasisAmount: 0,
    eligibleConfirmedBasisAmount: 0, eligiblePendingBasisAmount: 0, includedStatuses: ['마감됨'],
    missingBasisItemCount: 1, rejectedProofItemCount: 0, deliveryItemCount: 0, deliveryCompletedItemCount: 0,
  } },
})
assert.equal(deliveryProgressFor(missingBasisSubscription), '일부 배송완료', 'An active subscription without basis cannot be considered fully delivered from zero delivery counts')
assert.equal(deliveryProgressForCase(caseBasisFor([missingBasisSubscription]), [missingBasisSubscription]), '일부 배송완료')
const before = JSON.stringify(independent)
deliveryProgressForCase(caseBasisFor(independent), independent)
assert.equal(JSON.stringify(independent), before, 'Display helpers do not change source or manual fields')
console.log('Delivery progress: source evidence, partial/unknown, cancellation, ownership and merge checks passed')
