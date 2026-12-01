import assert from 'node:assert/strict'
import type { Lead, SalesChannelSummary } from '../src/types'
import { getSalesChannelReviewItems, groupSalesChannelReviewItems, isApprovedSubscriptionReviewPartner } from '../src/lib/salesChannelReview'
import { getStoredSalesChannels } from '../src/lib/salesChannels'
import { salesRouteTargetFor } from '../src/lib/salesRouteCorrections'
import { expectedRebateFor } from '../src/lib/salesFinance'

const approved = ['(주) 합성웨딩', '합성2', '합성3', '합성4', '합성5', '합성6', '합성7']
const admin = { role: 'admin' }
const manager = { role: 'manager', employeeNo: 'M1', displayName: '동명이인' }
const route = (amount: number | null = 100000, changes: Partial<SalesChannelSummary> = {}): SalesChannelSummary => ({
  channel1: '고객인증서비스(웨딩)', channel2: '웨딩매장행사', orderCount: 1, amount, ...changes,
})
const lead = (id: string, changes: Partial<Lead> = {}): Lead => ({
  id, registeredAt: '2026-10-01', updatedAt: '2026-11-01', customerName: '김준수', phoneLast4: '01012345678',
  gender: '미입력', partnerName: '(주) 합성웨딩', appointmentType: '이업종제휴', status: '구매완료', visitState: '방문',
  manager: '동명이인', managerEmployeeNo: 'M1', purchaseType: '일시불+구독', lumpSumAmount: 100000, subscriptionAmount: 100000,
  salesRawPeriods: { '2026-10': { period: '2026-10', sourceHash: 'PRIVATE-SALES-HASH', importedAt: '2026-11-01',
    orderCount: 1, confirmedOrderCount: 1, reservedOrderCount: 0, confirmedAmount: 100000, reservedAmount: 0,
    eligibleConfirmedAmount: 0, eligibleReservedAmount: 0, returnAmount: 0, channels: [route()] } },
  subscriptionRawPeriods: { '2026-10': { period: '2026-10', sourceHash: 'PRIVATE-SUB-HASH', importedAt: '2026-11-01',
    itemCount: 1, confirmedItemCount: 1, pendingItemCount: 0, confirmedBasisAmount: 100000, pendingBasisAmount: 0,
    eligibleConfirmedBasisAmount: 0, eligiblePendingBasisAmount: 0, includedStatuses: ['주문확정'],
    missingBasisItemCount: 0, rejectedProofItemCount: 0, channels: [route()] } }, ...changes,
})
const original = lead('source')
const before = JSON.stringify(original)
const feeBefore = expectedRebateFor(original)
const items = getSalesChannelReviewItems([original], admin, approved)
assert.equal(items.length, 2)
assert.equal(items[0].customerLabel, '김** / 5678')
assert(items.every(item => item.intakeDate === original.registeredAt && item.status === 'mismatch'))
assert(items.every(item => item.leadId === original.id && item.channel2 === '웨딩매장행사' && item.managerLabel === '동명이인'))
for (const privateField of ['김준수', '01012345678', 'PRIVATE', 'sourceHash', 'orderReference', '"amount":', 'staffRoute', 'correctedChannel']) assert(!JSON.stringify(items).includes(privateField))
assert.deepEqual(getSalesChannelReviewItems([original], manager, approved), items)
assert.equal(getSalesChannelReviewItems([original], { ...manager, employeeNo: 'M2' }, approved).length, 0, 'Matching staff names never bypass a different employee number')
assert.equal(getSalesChannelReviewItems([original], { ...manager, employeeNo: undefined }, approved).length, 0)
assert.equal(getSalesChannelReviewItems([lead('legacy', { managerEmployeeNo: undefined })], manager, approved).length, 0)
for (const role of ['partner', '데모 관리자', 'staff', '']) assert.equal(getSalesChannelReviewItems([original], { role }, approved).length, 0)
for (const role of ['admin', 'store_manager', 'assistant_manager']) assert.equal(getSalesChannelReviewItems([original], { role }, approved).length, 2)
assert.equal(getSalesChannelReviewItems([original], admin, []).length, 1, 'No explicit subscription list never falls back to the broader financial list')
assert(isApprovedSubscriptionReviewPartner('주식회사 합성웨딩', approved))
assert(!isApprovedSubscriptionReviewPartner('합성웨딩협력사', approved))
assert.equal(getSalesChannelReviewItems([lead('outside', { partnerName: '주식회사 더블유와이피코리아' })], admin, approved).length, 1)
for (const appointmentType of [undefined, '미선택'] as const) assert.equal(getSalesChannelReviewItems([lead('ordinary', { appointmentType })], admin, approved).length, 0)
for (const status of ['관리중', '취소', '상담 마감'] as const) assert.equal(getSalesChannelReviewItems([{ ...original, status }], admin, approved).length, 0)
for (const partnerName of ['', '(주)', '제휴사', '제휴업체 확인 필요']) assert.equal(getSalesChannelReviewItems([{ ...original, partnerName }], admin, approved).length, 0)

const cash = original.salesRawPeriods!['2026-10']
const sub = original.subscriptionRawPeriods!['2026-10']
const replaceRoutes = (value: Lead, channels: SalesChannelSummary[]): Lead => ({
  ...value, salesRawPeriods: { '2026-10': { ...value.salesRawPeriods!['2026-10'], channels } },
  subscriptionRawPeriods: { '2026-10': { ...value.subscriptionRawPeriods!['2026-10'], channels } },
})
for (const channels of [[route(0)], [route(1)], [route(-100)], [route(100, { orderCount: 0 })],
  [route(100, { channel2: '' })], [route(100, { channel1: '' })], [route(100, { channel2: '웨딩업체연결(수수료지급)' })]]) {
  assert.equal(getSalesChannelReviewItems([replaceRoutes(original, channels)], admin, approved).length, 0, 'No missing/zero/refund/matching path becomes a mismatch alert')
}
assert.equal(getSalesChannelReviewItems([replaceRoutes(original, [route(null)])], admin, approved).length, 2, 'Observed wrong paths remain known when one membership benefit basis is missing')
assert.equal(getSalesChannelReviewItems([replaceRoutes(original, [route(), route()])], admin, approved).length, 2, 'Duplicate stored paths do not create duplicate rows')
const missingSource = { ...original, salesRawPeriods: { '2026-10': { ...cash, sourceHash: '' } }, subscriptionRawPeriods: undefined }
assert.equal(getSalesChannelReviewItems([missingSource], admin, approved).length, 0, 'A known label without an original file source is not evidence')
const legacy = { ...original, salesRawPeriods: { '2026-10': { ...cash, channels: undefined } }, subscriptionRawPeriods: undefined }
assert.equal(getSalesChannelReviewItems([legacy], admin, approved).length, 0, 'Missing original labels are not invented as match or mismatch')
assert.equal(getSalesChannelReviewItems([{ ...original, salesRawPeriods: undefined, subscriptionRawPeriods: undefined }], manager, approved).length, 0)
assert.equal(getSalesChannelReviewItems([{ ...original, lumpSumAmount: 150000 }], admin, approved).length, 2, 'Manual amounts do not override original route findings')
const corrected = { ...original, salesRouteCorrections: getStoredSalesChannels(original).map((row, index) => ({
  ...salesRouteTargetFor(original, row), id: 'A'.repeat(19) + index, correctedChannel1: '고객인증서비스(웨딩)',
  correctedChannel2: '웨딩업체연결(수수료지급)', changedAt: '2026-11-03T01:00:00.000Z', changedBy: 'staff',
})) }
assert.deepEqual(getSalesChannelReviewItems([corrected], admin, approved), items, 'Staff-confirmed matching paths never override Excel mismatches or their grouping keys')
const zeroPeriod = { ...original, salesRawPeriods: { '2026-10': { ...cash, confirmedAmount: 0 } }, subscriptionRawPeriods: { '2026-10': { ...sub, confirmedBasisAmount: 0 } } }
assert.equal(getSalesChannelReviewItems([zeroPeriod], admin, approved).length, 0)

const reservedPeriod = { ...cash, confirmedOrderCount: 0, reservedOrderCount: 1, confirmedAmount: 0, reservedAmount: 100000,
  channels: [route(100000, { channel1: '오픈', channel2: '신규오픈' })] }
const reserved = { ...original, status: '관리중' as const, salesRawPeriods: { '2026-10': reservedPeriod } }
const reservation = getSalesChannelReviewItems([reserved], manager, approved)
assert.deepEqual(reservation.map(item => [item.kind, item.status, item.orderStage, item.channel2]), [['lumpSum', 'mismatch', 'reservation', '신규오픈']])
assert.equal(getSalesChannelReviewItems([reserved], { ...manager, employeeNo: 'M2' }, approved).length, 0)
for (const status of ['취소', '상담 마감'] as const) assert.equal(getSalesChannelReviewItems([{ ...reserved, status }], manager, approved).length, 0)
assert.equal(getSalesChannelReviewItems([{ ...reserved, lumpSumSourceId: 'other-owner' }], manager, approved).length, 0)
const tentativePeriod = { ...reservedPeriod, reservedOrderCount: 0, reservedAmount: 0, tentativeOrderCount: 1, tentativeAmount: 100000 }
assert.equal(getSalesChannelReviewItems([{ ...reserved, salesRawPeriods: { '2026-10': tentativePeriod } }], manager, approved)[0]?.orderStage, 'tentative')
const bothPending = { ...reservedPeriod, orderCount: 2, tentativeOrderCount: 1, tentativeAmount: 50000, channels: [route(150000, { orderCount: 2 })] }
assert.equal(getSalesChannelReviewItems([{ ...reserved, salesRawPeriods: { '2026-10': bothPending } }], manager, approved)[0]?.orderStage, 'tentative-and-reservation')
const sharedPath = { ...reservedPeriod, orderCount: 2, confirmedOrderCount: 1, confirmedAmount: 50000, channels: [route(150000, { orderCount: 2 })] }
assert.equal(getSalesChannelReviewItems([{ ...reserved, salesRawPeriods: { '2026-10': sharedPath } }], manager, approved).length, 1, 'One original monthly path does not become separate pending and confirmed alerts')
const differentPaths = { ...sharedPath, channels: [route(50000), route(100000, { channel2: '웨딩업체연결(수수료지급)' })] }
for (const status of ['관리중', '구매완료'] as const) {
  const mixed = getSalesChannelReviewItems([{ ...reserved, status, subscriptionRawPeriods: undefined, salesRawPeriods: { '2026-10': differentPaths } }], manager, approved)
  assert.deepEqual(mixed.map(item => [item.status, item.orderStage, item.channel1, item.channel2]), [['mismatch', undefined, '고객인증서비스(웨딩)', '웨딩매장행사']], 'A mixed-stage period exposes its actual mismatched Excel path without inventing the order stage')
}
const pendingWithMultiplePaths = { ...bothPending, channels: differentPaths.channels }
assert.equal(getSalesChannelReviewItems([{ ...reserved, salesRawPeriods: { '2026-10': pendingWithMultiplePaths } }], manager, approved)[0]?.orderStage, undefined)

const owner = lead('owner', { caseGroupId: 'pair', caseBasisLeadId: 'alias' })
const alias = lead('alias', { caseGroupId: 'pair', caseBasisLeadId: 'alias', lumpSumSourceId: 'owner', subscriptionSourceId: 'owner', managerEmployeeNo: 'M2' })
assert.equal(getSalesChannelReviewItems([owner, alias], admin, approved).length, 2)
assert.equal(getSalesChannelReviewItems([alias], admin, approved).length, 0)
assert.equal(getSalesChannelReviewItems([owner, alias], { ...manager, employeeNo: 'M2' }, approved).length, 0)
const independent = lead('independent', { caseGroupId: 'pair', caseBasisLeadId: 'owner', managerEmployeeNo: 'M2' })
const independentItems = getSalesChannelReviewItems([owner, independent], admin, approved)
assert.equal(independentItems.length, 4)
assert.equal(new Set(independentItems.map(item => item.caseKey)).size, 1)
assert.equal(getSalesChannelReviewItems([owner, independent], manager, approved).length, 2)
assert.equal(getSalesChannelReviewItems([owner, independent], { ...manager, employeeNo: 'M2' }, approved).length, 2)
assert.deepEqual(getSalesChannelReviewItems([original, original], admin, approved), items)
assert.notDeepEqual(getSalesChannelReviewItems([lead('source', { managerEmployeeNo: 'M2' })], admin, approved).map(item => item.key), items.map(item => item.key))
assert.notDeepEqual(getSalesChannelReviewItems([replaceRoutes(original, [route(200000)])], admin, approved).map(item => item.key), items.map(item => item.key))
assert.equal(groupSalesChannelReviewItems(items).length, 1, 'Identical cash and subscription findings share one customer popup card')
assert.equal(expectedRebateFor(original), feeBefore)
assert.equal(JSON.stringify(original), before)
console.log('salesChannelReview: original Excel mismatches only, immutable amounts, viewer scopes, deduplication, pending-stage precision and ignored staff corrections passed')