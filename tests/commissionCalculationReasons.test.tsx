import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { CommissionCalculationHelp } from '../src/components/CommissionCalculationHelp.tsx'
import { expectedRebateBreakdownFor } from '../src/lib/salesFinance.ts'
import type { Lead, SalesRawPeriod, SubscriptionRawPeriod } from '../src/types.ts'
const cash: SalesRawPeriod = { period: '2026-11', sourceHash: 'synthetic-reserved-cash', importedAt: '2026-12-01', orderCount: 16, confirmedOrderCount: 0, reservedOrderCount: 16, confirmedAmount: 0, reservedAmount: 19_329_000, settlementBasisAmount: 0, eligibleConfirmedAmount: 0, eligibleReservedAmount: 19_329_000, returnAmount: 0 }
const subscription: SubscriptionRawPeriod = { period: '2026-11', sourceHash: 'synthetic-confirmed-subscription', importedAt: '2026-12-01', itemCount: 2, confirmedItemCount: 2, pendingItemCount: 0, confirmedBasisAmount: 6_506_000, pendingBasisAmount: 0, settlementBasisAmount: 6_506_000, eligibleConfirmedBasisAmount: 6_506_000, eligiblePendingBasisAmount: 0, includedStatuses: ['주문확정'], missingBasisItemCount: 0, rejectedProofItemCount: 0 }
const lead: Lead = { id: 'synthetic-commission', registeredAt: '2026-11-29', customerName: '검증고객', phoneLast4: '0000', gender: '미입력', partnerName: '(주)아이니웨딩네트웍스', appointmentType: '상담예약(이업종)', status: '구매완료', visitState: '방문', purchaseType: '일시불+구독', lumpSumAmount: 19_329_000, subscriptionAmount: 6_506_000, note: '수기 메모 보존', updatedAt: '2026-12-01', salesRawPeriods: { '2026-11': cash }, subscriptionRawPeriods: { '2026-11': subscription } }
const render = (value: Lead) => renderToStaticMarkup(<CommissionCalculationHelp lead={value}/>)
const before = JSON.stringify(lead)
assert.deepEqual(expectedRebateBreakdownFor(lead), { lumpSumBasis: 0, subscriptionBasis: 6_506_000, lumpSumCommission: 0, subscriptionCommission: 97_590, total: 97_590 })
const pending = render(lead)
assert.match(pending, /예약 19,329,000원 · 확정 전 미반영/)
assert.match(pending, /6,506,000원.*1.5%.*97,590원/)
assert.doesNotMatch(pending, /정산 기준액 미반영/, 'A known reservation is explained with its actual stage')
const confirmed = { ...lead, salesRawPeriods: { '2026-11': { ...cash, sourceHash: 'synthetic-confirmed-cash', confirmedOrderCount: 16, reservedOrderCount: 0, confirmedAmount: 19_329_000, reservedAmount: 0, eligibleConfirmedAmount: 19_329_000, eligibleReservedAmount: 0, settlementBasisAmount: 19_329_000 } } }
assert.equal(expectedRebateBreakdownFor(confirmed).total, 484_170)
assert.match(render(confirmed), /19,329,000원.*2%.*386,580원/)
assert.doesNotMatch(render(confirmed), /확정 전 미반영/)
const canceled = { ...lead, salesRawPeriods: { '2026-11': { ...cash, sourceHash: 'synthetic-canceled-cash', reservedOrderCount: 0, reservedAmount: 0, eligibleReservedAmount: 0, cancelledOrderCount: 16, cancelledAmount: 19_329_000 } } }
assert.equal(expectedRebateBreakdownFor(canceled).total, 97_590, 'Preserved canceled cash never becomes commission')
assert.match(render(canceled), /취소 주문 제외/)
const alias = { ...lead, caseBasisLeadId: 'different-basis' }
assert.equal(expectedRebateBreakdownFor(alias).total, 0)
assert.match(render(alias), /기준 고객에서 계산/)
const manual = { ...lead, purchaseType: '일시불' as const, lumpSumAmount: 100_000, subscriptionAmount: undefined, salesRawPeriods: undefined, subscriptionRawPeriods: undefined }
assert.equal(expectedRebateBreakdownFor(manual).total, 2_000)
assert.match(render(manual), /수기 입력 기준/)
assert.match(render({ ...lead, partnerName: '검증 비대상 업체' }), /수수료 대상 업체 아님/)
assert.equal(JSON.stringify(lead), before)
console.log('Commission reasons: reserved cash excluded, confirmed transition, canceled protection, shared basis, manual amounts and no mutation passed')
