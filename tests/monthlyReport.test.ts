import assert from 'node:assert/strict'
import { buildMonthlyReport } from '../src/lib/monthlyReport.ts'
import { buildExecutiveMetrics, executiveTotalSalesFor } from '../src/lib/executiveMetrics.ts'
import type { Lead, SalesRawPeriod } from '../src/types.ts'

const lead = (id: string, changes: Partial<Lead> = {}): Lead => ({
  id, registeredAt: '2026-12-01', customerName: '검증고객', phoneLast4: '0000',
  gender: '미입력', partnerName: 'A 업체', appointmentType: '이업종제휴',
  status: '관리중', visitState: '미정', updatedAt: '2026-12-01T00:00:00Z', ...changes,
})
const raw = (changes: Partial<SalesRawPeriod> = {}): SalesRawPeriod => ({
  period: '2026-11', sourceHash: 'synthetic', importedAt: '2026-12-01',
  orderCount: 1, confirmedOrderCount: 1, reservedOrderCount: 0,
  confirmedAmount: 1_000, reservedAmount: 0, settlementBasisAmount: 1_000,
  eligibleConfirmedAmount: 1_000, eligibleReservedAmount: 0, returnAmount: 0, ...changes,
})

// A single chosen basis is kept, even when its document falls after today's cutoff.
const chosen = [
  lead('early', { caseGroupId: 'linked', caseBasisLeadId: 'basis', registeredAt: '2026-12-11', status: '취소' }),
  lead('basis', { caseGroupId: 'linked', caseBasisLeadId: 'basis', registeredAt: '2026-12-20',
    status: '구매완료', visitState: '구매완료', appointmentType: '상담예약(이업종)', purchaseType: '일시불', lumpSumAmount: 2_000 }),
]
const rows = [
  lead('prior-first', { registeredAt: '2026-11-01', status: '구매완료', visitState: '방문', purchaseType: '일시불', lumpSumAmount: 1_000 }),
  lead('prior-cutoff', { registeredAt: '2026-11-12', visitState: '구매완료', appointmentType: '상담예약(이업종)' }),
  lead('prior-later', { registeredAt: '2026-11-20', status: '상담 마감' }),
  lead('current-first', { registeredAt: '2026-12-01', status: '구매완료', purchaseType: '일시불', lumpSumAmount: 3_000 }),
  lead('current-cutoff', { registeredAt: '2026-12-12', visitState: '방문' }),
  lead('current-future', { registeredAt: '2026-12-13', status: '구매완료', purchaseType: '일시불', lumpSumAmount: 99_000 }),
  lead('unknown-type', { registeredAt: '2026-12-02', appointmentType: '미선택' }),
  ...chosen,
]
const before = JSON.stringify(rows)
const open = buildMonthlyReport(rows, '2026-12', '2026-12-12')
assert.equal(open.current.cases, 4, 'One linked customer, one registration cohort; future intake is excluded')
assert.equal(open.current.endDay, 12)
assert.equal(open.current.throughDate, '2026-12-12')
assert.equal(open.previous?.endDay, 12)
assert.equal(open.previous?.cases, 2, 'Previous month uses the same ordinal-day cutoff')
assert.equal(open.previousFull?.cases, 3, 'Full previous-month intake is separately available as a baseline')
assert.equal(open.current.completed, 2)
assert.equal(open.current.visited, 2, 'A purchase status alone does not manufacture a recorded visit')
assert.equal(open.current.sales, 5_000, 'The chosen basis outside the cutoff remains part of its original case')
assert.equal(open.current.purchaseRate, 50, 'Purchase rate denominator is all registered logical cases')
assert.equal(open.previous?.purchaseRate, 50)
assert.deepEqual(open.changes.purchaseRate, { difference: 0, percent: null })
assert.deepEqual(open.changes.cases, { difference: 2, percent: 100 })
assert.equal(open.channels.length, 2, 'Only the two supported intake routes are rendered')
assert.deepEqual(open.channels.map(row => [row.method, row.current, row.previous]), [['이업종제휴', 2, 1], ['상담예약(이업종)', 1, 1]])
assert.equal(open.channels[1].label, '상담예약 (이업종)')
assert.equal(open.current.unclassifiedCases, 1, 'Unknown intake is kept separate, never relabeled as a supported route')
assert.equal(open.channels.reduce((sum, row) => sum + row.current, 0) + open.current.unclassifiedCases, open.current.cases)
assert.deepEqual(open.cumulative.at(-1), { day: 12, current: 4, previous: 2 })
assert.equal(open.cumulative.length, 12, 'No future points are invented for an open month')
assert.deepEqual(open.cumulative[0], { day: 1, current: 1, previous: 1 })
assert.equal(open.intakeTarget?.baseline, 3)
assert.equal(open.intakeTarget?.remaining, 0)
assert.equal(open.intakeTarget?.remainingDays, 19)
assert.equal(open.intakeTarget?.requiredDaily, 0)
assert.equal(JSON.stringify(rows), before, 'Reports preserve source money, memos, statuses and linked relationships')

const gap = buildMonthlyReport([lead('now'), ...[1, 2, 3, 4].map(day => lead(`prior-${day}`, { registeredAt: `2026-11-${String(day).padStart(2, '0')}` }))], '2026-12', '2026-12-12')
assert.equal(gap.intakeTarget?.remaining, 3)
assert.equal(gap.intakeTarget?.requiredDaily, 3 / 19)
const lastDay = buildMonthlyReport(rows, '2026-12', '2026-12-31')
assert.equal(lastDay.intakeTarget?.remainingDays, 0)
assert.equal(lastDay.intakeTarget?.requiredDaily, null, 'No divide-by-zero daily target on the last calendar day')

// Closed months compare full cohorts, not the day of today's different month.
const closed = buildMonthlyReport(rows, '2026-12', '2027-01-02')
assert.equal(closed.isPartialMonth, false)
assert.equal(closed.current.endDay, 31)
assert.equal(closed.current.cases, 5)
assert.equal(closed.previous?.endDay, 30)
assert.equal(closed.previous?.cases, 3)
assert.equal(closed.previousFull?.cases, 3)
assert.deepEqual(closed.cumulative.at(-1), { day: 31, current: 5, previous: null }, 'Do not invent Nov31')
assert.deepEqual(closed.intakeTarget, { baseline: 3, remaining: 0, remainingDays: 0, requiredDaily: null }, 'Closed month retains its known comparison baseline without a future daily target')
const closedShortMonth = buildMonthlyReport([
  lead('sep30', { registeredAt: '2026-09-30' }),
  lead('aug31', { registeredAt: '2026-08-31' }),
], '2026-09', '2026-12-12')
assert.deepEqual(closedShortMonth.cumulative.at(-1), { day: 31, current: null, previous: 1 })
const february = buildMonthlyReport([
  lead('mar1', { registeredAt: '2028-03-01' }),
  lead('feb29', { registeredAt: '2028-02-29' }),
], '2028-03', '2028-03-31')
assert.equal(february.previous?.throughDate, '2028-02-29', 'Prior cutoff respects leap-year month length')
assert.equal(february.cumulative[29].previous, null)

// Missing previous data is distinct from a true zero within the current scope.
const missing = buildMonthlyReport([lead('only-current')], '2026-12', '2026-12-12')
assert.equal(missing.previous, null)
assert.equal(missing.previousFull, null)
assert.equal(missing.intakeTarget, null)
assert.equal(missing.channels[0].previous, null)
assert.equal(missing.changes.cases.difference, null)
assert.ok(missing.cumulative.every(point => point.previous === null))
const zeroPrior = buildMonthlyReport([
  lead('current-a'), lead('prior-other-partner', { registeredAt: '2026-11-01', partnerName: 'B 업체' }),
], '2026-12', '2026-12-12', 'A 업체')
assert.equal(zeroPrior.previous?.cases, 0)
assert.equal(zeroPrior.previous?.purchaseRate, null)
assert.equal(zeroPrior.changes.cases.difference, 1)
assert.equal(zeroPrior.changes.cases.percent, null, 'Growth from zero is undefined, not infinity or 100%')
assert.ok(zeroPrior.cumulative.every(point => point.previous === 0))
const afterCutoffOnly = buildMonthlyReport([lead('current'), lead('late-prior', { registeredAt: '2026-11-20' })], '2026-12', '2026-12-12')
assert.equal(afterCutoffOnly.previous?.cases, 0, 'A known source month with no intake by the cutoff is a true zero')
assert.equal(afterCutoffOnly.previousFull?.cases, 1)
assert.equal(buildMonthlyReport([], '2026-12', '2026-12-12').current.purchaseRate, null)

const crossPartner = [
  lead('foreign-intake', { caseGroupId: 'company-case', caseBasisLeadId: 'owned-basis', registeredAt: '2026-11-02', partnerName: 'B 업체' }),
  lead('owned-basis', { caseGroupId: 'company-case', caseBasisLeadId: 'owned-basis', registeredAt: '2026-12-01', partnerName: 'A 업체', status: '구매완료', purchaseType: '일시불', lumpSumAmount: 4_000 }),
]
const ownNovember = buildMonthlyReport(crossPartner, '2026-11', '2026-12-12', 'A 업체')
assert.equal(ownNovember.current.cases, 1)
assert.equal(ownNovember.current.sales, 4_000)
assert.equal(buildMonthlyReport(crossPartner, '2026-12', '2026-12-12', 'A 업체').current.cases, 0, 'Company filtering cannot move the first registration cohort')
const foreignNovember = buildMonthlyReport(crossPartner, '2026-11', '2026-12-12', 'B 업체')
assert.equal(foreignNovember.current.cases, 1)
assert.equal(foreignNovember.current.completed, 0, 'Excluded basis is not re-elected inside another company scope')
assert.equal(foreignNovember.current.sales, 0)
assert.equal(foreignNovember.current.unclassifiedCases, 1)
assert.equal(foreignNovember.cumulative.at(-1)?.current, 1)

// Keep all existing financial distinctions: manual, confirmed RAW, reservation,
// signed return offsets, and canceled source orders. Do not equate status with money.
const financialRows = [
  lead('canceled-source', { registeredAt: '2026-11-03', status: '구매완료', purchaseType: '일시불', lumpSumAmount: 0,
    salesRawPeriods: { '2026-11': raw({ orderCount: 0, confirmedOrderCount: 0, confirmedAmount: 0, settlementBasisAmount: 0, eligibleConfirmedAmount: 0, cancelledOrderCount: 1, cancelledAmount: 10_000 }) } }),
  lead('pending-source', { registeredAt: '2026-11-04', purchaseType: '일시불', lumpSumAmount: 3_000,
    salesRawPeriods: { '2026-11': raw({ confirmedAmount: 2_000, settlementBasisAmount: 2_000, reservedAmount: 1_000, reservedOrderCount: 1 }) } }),
  lead('signed-return', { registeredAt: '2026-11-05', purchaseType: '일시불', lumpSumAmount: 900,
    salesRawPeriods: { '2026-11': raw({ confirmedAmount: -100, settlementBasisAmount: -100, reservedAmount: 1_000, reservedOrderCount: 1, returnAmount: -100 }) } }),
  lead('manual-purchase', { registeredAt: '2026-11-06', status: '구매완료', purchaseType: '일시불', lumpSumAmount: 500,
    memoHistory: [{ id: 'note', date: '2026-11-06', manager: '테스트', content: '보존 확인' }] }),
  lead('conflict-a', { registeredAt: '2026-11-07', caseGroupId: 'unresolved', status: '구매완료', purchaseType: '일시불', lumpSumAmount: 9_000 }),
  lead('conflict-b', { registeredAt: '2026-11-08', caseGroupId: 'unresolved', status: '구매완료', purchaseType: '일시불', lumpSumAmount: 8_000 }),
]
const financialBefore = JSON.stringify(financialRows)
const financialReport = buildMonthlyReport([...financialRows, financialRows[0]], '2026-11', '2026-12-12')
assert.equal(financialReport.current.cases, 5, 'Repeated document and linked RAW records never become new customers')
assert.equal(financialReport.current.basisRequiredCount, 1)
assert.equal(financialReport.current.sales, 4_400, 'Canceled source and unresolved amounts are excluded; reservations and signed offsets remain')
assert.equal(financialReport.current.sales, executiveTotalSalesFor(buildExecutiveMetrics(financialRows, '2026-11', '2026-12-12').current))
assert.equal(JSON.stringify(financialRows), financialBefore)
const frozen = financialRows.map(row => Object.freeze({ ...row }))
assert.equal(buildMonthlyReport(frozen, '2026-11', '2026-12-12').current.sales, 4_400)

const future = buildMonthlyReport(rows, '2027-01', '2026-12-12')
assert.equal(future.isFutureMonth, true)
assert.equal(future.current.cases, 0)
assert.equal(future.current.throughDate, null)
assert.equal(future.previous, null)
assert.deepEqual(future.cumulative, [])
assert.equal(future.intakeTarget, null)
assert.throws(() => buildMonthlyReport(rows, '2026-13', '2026-12-12'), RangeError)
assert.throws(() => buildMonthlyReport(rows, '2026-12', '2026-02-30'), RangeError)
assert.equal(buildMonthlyReport([lead('invalid-date', { registeredAt: '2026-11-31' })], '2026-11', '2026-12-12').current.cases, 0)
console.log('monthlyReport: cohort, cutoff, source, scope, financial and no-mutation checks passed')