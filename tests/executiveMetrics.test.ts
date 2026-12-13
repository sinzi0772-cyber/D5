import assert from 'node:assert/strict'
import { buildExecutiveMetrics, executiveTotalSalesFor, getDefaultExecutiveMonth, getExecutiveMonthCaseLeads, getExecutiveMonthLeads, getExecutiveMonths, getTopCommissionPartners, getTopReferralPartners, type ExecutivePartnerSummary } from '../src/lib/executiveMetrics.ts'
import { expectedRebateFor } from '../src/lib/salesFinance.ts'
import type { Lead, SalesRawPeriod } from '../src/types.ts'

const lead = (id: string, changes: Partial<Lead> = {}): Lead => ({
  id,
  registeredAt: '2026-09-10',
  customerName: id,
  phoneLast4: '1234',
  gender: '미입력',
  partnerName: '(주)다이렉트컴즈',
  appointmentType: '이업종제휴',
  status: '관리중',
  visitState: '미정',
  updatedAt: '2026-09-10T00:00:00Z',
  ...changes,
})

const rows = [
  lead('couple-first', { caseGroupId: 'couple', registeredAt: '2026-08-31', manager: 'A', status: '취소', purchaseType: '일시불', purchaseAmount: 99_000 }),
  lead('couple-later', { caseGroupId: 'couple', registeredAt: '2026-09-01', manager: 'B', status: '구매완료', purchaseType: '일시불+구독', lumpSumAmount: 1_000_000, subscriptionAmount: 2_000_000 }),
  lead('finished', { manager: 'A', status: '구매완료', partnerName: '대상 아닌 업체', purchaseType: '구독', purchaseAmount: 1_000_000 }),
  lead('finished-no-amount', { manager: 'A', status: '구매완료' }),
  lead('active-amount', { manager: 'A', purchaseType: '일시불', purchaseAmount: 8_000_000, visitScheduledDate: '2026-10-02', memoHistory: [{ id: 'm1', date: '2026-10-01', manager: 'A', content: '연락' }] }),
  lead('closed', { manager: 'A', status: '상담 마감' }),
  lead('canceled', { manager: 'A', status: '취소' }),
  lead('unassigned', { registeredAt: '2026-09-26', visitScheduledDate: '2026-10-01' }),
  lead('already-visited', { manager: 'B', visitScheduledDate: '2026-09-30', visitState: '방문', note: '확인', updatedAt: '2026-10-02T23:00:00Z' }),
  lead('schedule-canceled', { manager: 'B', visitScheduledDate: '2026-09-30', visitState: '일정취소', memoHistory: [{ id: 'm2', date: '2026-09-26', manager: 'B', content: '변경' }] }),
]

const metrics = buildExecutiveMetrics(rows, '2026-09', '2026-10-03')
assert.equal(metrics.current.cases, 8)
assert.equal(metrics.current.customerCount, 8)
assert.equal(metrics.current.completed, 2)
assert.equal(metrics.current.active, 4)
assert.equal(metrics.current.closed, 1)
assert.equal(metrics.current.canceled, 1)
assert.equal(metrics.current.conversionRate, 25)
assert.equal(metrics.current.sales, 1_000_000, 'Only completed customer amounts are sales')
assert.equal(metrics.current.expectedCommission, 0, 'Active manual amounts and subscriptions from ineligible partners stay out of commission while sale totals remain intact')
assert.equal(metrics.current.missingAmounts, 1)
assert.equal(metrics.previous.cases, 1, 'Cross-month linked group belongs only to earliest intake month')
assert.equal(metrics.previous.customerCount, 1)
assert.equal(metrics.previous.completed, 1, 'One completed member makes one completed case')
assert.equal(metrics.previous.canceled, 0, 'Case outcome categories are exclusive')
assert.equal(metrics.previous.sales, 0, 'Conflicting whole customer data remains excluded until a basis is chosen')
assert.equal(metrics.previous.expectedCommission, 0, 'Never sum independent A/B source records inside one customer')
assert.equal(metrics.previous.basisRequiredCount, 1)
assert.equal(metrics.current.reservedSales, 0)
assert.equal(executiveTotalSalesFor(metrics.current), 1_000_000, 'Current month total keeps completed manual amounts and zero pending bases')
assert.equal(executiveTotalSalesFor(metrics.previous), 0, 'Unresolved case money is excluded without moving its intake month')
assert.equal(executiveTotalSalesFor(Object.freeze({ sales: -100, reservedSales: 70 })), -30, 'Display aggregation must preserve signed money without clamping or mutating it')
assert.deepEqual(metrics.actions.unassigned.map(item => item.id), ['unassigned'])
assert.deepEqual(metrics.actions.overdue.map(item => item.id), ['unassigned', 'active-amount'])
assert.deepEqual(metrics.actions.stale.map(item => item.id).sort(), ['schedule-canceled', 'unassigned'])
assert.equal(metrics.partners.reduce((total, item) => total + item.cases, 0), metrics.current.cases)
assert.equal(metrics.managers.find(item => item.name === 'A')?.assigned, 5)
assert.equal(metrics.current.managementRecords, 3)
assert.equal(getExecutiveMonthLeads(rows, '2026-08').length, 2)
assert.deepEqual(getExecutiveMonths(rows), ['2026-09', '2026-08'])
assert.equal(getDefaultExecutiveMonth(rows, '2026-10-03'), '2026-10', 'Current calendar month remains selected even when the newest source month is earlier')
assert.equal(getDefaultExecutiveMonth([], '2026-10-03'), '2026-10')
assert.equal(buildExecutiveMetrics([], '2026-01', '2026-10-03').previousMonth, '2025-12')
assert.equal(buildExecutiveMetrics([], '2026-10', '2026-10-03').current.conversionRate, 0)
assert.throws(() => buildExecutiveMetrics(rows, '2026-13', '2026-10-03'), RangeError)
assert.throws(() => buildExecutiveMetrics(rows, '2026-10', '2026-02-30'), RangeError)

const crossPartnerCouple = [
  lead('first-partner-a', { caseGroupId: 'cross-partner', registeredAt: '2026-08-31', partnerName: 'A 업체' }),
  lead('later-partner-b', { caseGroupId: 'cross-partner', registeredAt: '2026-09-01', partnerName: 'B 업체', status: '구매완료', purchaseType: '일시불', purchaseAmount: 1_000_000 }),
  lead('active-partner-b', { registeredAt: '2026-09-10', partnerName: 'B 업체' }),
]
const partnerBAugust = buildExecutiveMetrics(crossPartnerCouple, '2026-08', '2026-10-03', 'B 업체')
const partnerBSeptember = buildExecutiveMetrics(crossPartnerCouple, '2026-09', '2026-10-03', 'B 업체')
assert.equal(partnerBAugust.current.cases, 1, 'Partner B keeps the complete group original August cohort')
assert.equal(partnerBAugust.current.customerCount, 1, 'Partner filter includes only its own customer')
assert.equal(partnerBAugust.current.completed, 1)
assert.equal(partnerBAugust.current.sales, 1_000_000)
assert.equal(partnerBAugust.current.expectedCommission, 20000, 'A completed manual purchase earns expected commission for its original referring partner')
assert.equal(partnerBSeptember.current.cases, 1, 'The later linked member does not become a new September case')
assert.equal(partnerBSeptember.current.completed, 0)
assert.equal(partnerBSeptember.previous.cases, 1)
assert.deepEqual(getExecutiveMonthLeads(crossPartnerCouple, '2026-08', 'B 업체').map(item => item.id), ['later-partner-b'])
assert.deepEqual(getExecutiveMonthLeads(crossPartnerCouple, '2026-09', 'B 업체').map(item => item.id), ['active-partner-b'])
assert.deepEqual(partnerBAugust.actions.unassigned, [], 'Action queues exclude another intake month, even for the same partner')
assert.deepEqual(partnerBAugust.actions.stale, [])
assert.deepEqual(partnerBSeptember.actions.unassigned.map(item => item.id), ['active-partner-b'], 'Action queues use the same selected month and partner scope as summary cards')
assert.deepEqual(partnerBSeptember.actions.stale.map(item => item.id), ['active-partner-b'])

const monthlyActionRows = [
  lead('prior-month', { registeredAt: '2026-08-29', visitScheduledDate: '2026-09-01' }),
  lead('selected-month', { registeredAt: '2026-09-15', visitScheduledDate: '2026-09-20' }),
  lead('next-month', { registeredAt: '2026-10-01', visitScheduledDate: '2026-10-02' }),
  lead('linked-prior-first', { caseGroupId: 'action-prior-case', registeredAt: '2026-08-31', partnerName: 'A 업체', status: '취소' }),
  lead('linked-prior-later', { caseGroupId: 'action-prior-case', registeredAt: '2026-09-01', partnerName: 'B 업체', visitScheduledDate: '2026-09-10' }),
  lead('linked-selected-first', { caseGroupId: 'action-selected-case', registeredAt: '2026-09-30', partnerName: 'A 업체', status: '취소' }),
  lead('linked-selected-later', { caseGroupId: 'action-selected-case', registeredAt: '2026-10-01', partnerName: 'B 업체', visitScheduledDate: '2026-10-02' }),
]
const monthlyActionBefore = JSON.stringify(monthlyActionRows)
const septemberActions = buildExecutiveMetrics(monthlyActionRows, '2026-09', '2026-10-10').actions
for (const key of ['unassigned', 'overdue', 'stale'] as const) {
  assert.deepEqual(septemberActions[key].map(item => item.id), ['selected-month', 'linked-selected-later'], `${key} includes only managing customers whose complete case belongs to September`)
  assert.deepEqual(buildExecutiveMetrics(monthlyActionRows, '2026-09', '2026-10-10', 'B 업체').actions[key].map(item => item.id), ['linked-selected-later'], `${key} applies company scope after retaining the whole linked case original month`)
  assert.deepEqual(buildExecutiveMetrics(monthlyActionRows, '2026-08', '2026-10-10', 'B 업체').actions[key].map(item => item.id), ['linked-prior-later'], `${key} includes a later registered customer in its complete case original August month`)
  assert.deepEqual(buildExecutiveMetrics(monthlyActionRows, '2026-11', '2026-10-10').actions[key], [], `${key} is empty when the selected intake month has no cases`)
}
assert.equal(JSON.stringify(monthlyActionRows), monthlyActionBefore, 'Monthly action scoping does not change registration, linked cases, company, status, or memo data')

const allPartnersAugust = buildExecutiveMetrics(crossPartnerCouple, '2026-08', '2026-10-03')
assert.equal(allPartnersAugust.current.cases, 1, 'A cross-company connected case still counts only once overall')
assert.equal(allPartnersAugust.partners.reduce((sum, row) => sum + row.cases, 0), 2, 'Each involved company has one participating case, so company case counts are not additive')
assert.equal(allPartnersAugust.partners.find(row => row.name === 'A 업체')?.sales, 0, 'The first intake company must not receive another company customer sales')
assert.equal(allPartnersAugust.partners.find(row => row.name === 'A 업체')?.expectedCommission, 0)
const partnerBAugustRow = allPartnersAugust.partners.find(row => row.name === 'B 업체')!
const { name: partnerBName, ...partnerBAmounts } = partnerBAugustRow
assert.equal(partnerBName, 'B 업체')
assert.deepEqual(partnerBAmounts, partnerBAugust.current, 'The company row and its filtered dashboard must include exactly the same customers and financial amounts')
assert.equal(allPartnersAugust.partners.reduce((sum, row) => sum + row.sales, 0), allPartnersAugust.current.sales)
assert.equal(allPartnersAugust.partners.reduce((sum, row) => sum + row.expectedCommission, 0), allPartnersAugust.current.expectedCommission)

const rawPeriod = (changes: Partial<SalesRawPeriod> = {}): SalesRawPeriod => ({
  period: '2026-09',
  sourceHash: 'anonymous-fixture',
  importedAt: '2026-10-04T00:00:00Z',
  orderCount: 2,
  confirmedOrderCount: 1,
  reservedOrderCount: 1,
  confirmedAmount: 2_000_000,
  settlementBasisAmount: 2_000_000,
  reservedAmount: 1_000_000,
  eligibleConfirmedAmount: 2_000_000,
  eligibleReservedAmount: 1_000_000,
  returnAmount: 0,
  ...changes,
})

const rawRows = [
  lead('raw-active', {
    manager: 'A', purchaseType: '일시불+구독', lumpSumAmount: 3_000_000, subscriptionAmount: 1_000_000,
    salesRawPeriods: { '2026-09': rawPeriod() },
    memoHistory: [{ id: 'raw-note', date: '2026-09-15', manager: 'A', content: '수기 관리 보존' }],
  }),
  lead('raw-completed', {
    manager: 'B', status: '구매완료', purchaseType: '일시불+구독', lumpSumAmount: 3_000_000, subscriptionAmount: 1_000_000,
    salesRawPeriods: { '2026-09': rawPeriod({ eligibleConfirmedAmount: 500_000, eligibleReservedAmount: 0 }) },
  }),
  lead('raw-route-ineligible', {
    manager: 'B', status: '취소', purchaseType: '일시불', lumpSumAmount: 3_000_000,
    salesRawPeriods: { '2026-09': rawPeriod({ eligibleConfirmedAmount: 0, eligibleReservedAmount: 0 }) },
  }),
  lead('raw-manually-changed', {
    manager: 'B', status: '구매완료', purchaseType: '일시불', lumpSumAmount: 4_000_000,
    salesRawPeriods: { '2026-09': rawPeriod() },
  }),
]
const rawBefore = JSON.stringify(rawRows)
const rawMetrics = buildExecutiveMetrics(rawRows, '2026-09', '2026-10-04')
assert.equal(rawMetrics.current.sales, 11_000_000, 'RAW confirmed orders count independently of customer status; reservation amounts do not')
assert.equal(rawMetrics.current.reservedSales, 3_000_000, 'Only current RAW evidence contributes separate reservation money')
assert.equal(executiveTotalSalesFor(rawMetrics.current), 14_000_000, 'Total sales includes current RAW pending bases once')
assert.equal(rawMetrics.partners.reduce((total, row) => total + executiveTotalSalesFor(row), 0), executiveTotalSalesFor(rawMetrics.current), 'Company totals reconcile after combining confirmed and pending bases')
assert.equal(rawMetrics.managers.reduce((total, row) => total + executiveTotalSalesFor(row), 0), executiveTotalSalesFor(rawMetrics.current), 'Manager monetary totals remain additive for their own customers')
const changedManualTotal = buildExecutiveMetrics([rawRows[3]], '2026-09', '2026-10-04').current
assert.equal(changedManualTotal.reservedSales, 0, 'A changed manual amount does not retain old RAW pending money')
assert.equal(executiveTotalSalesFor(changedManualTotal), 4_000_000, 'Current manual amount replaces stale RAW confirmed and pending bases')
assert.equal(rawMetrics.current.expectedCommission, 175_000, 'Completed manual purchases contribute, but a mismatched total cannot exceed the known payable share of mixed RAW')
assert.equal(rawMetrics.current.completed, 2, 'RAW financial evidence does not change manual outcome counts')
assert.equal(rawMetrics.current.active, 1)
assert.equal(rawMetrics.current.canceled, 1)
assert.equal(rawMetrics.current.completedCustomers, 2)
assert.equal(rawMetrics.current.managementRecords, 1)
assert.equal(rawMetrics.managers.find(row => row.name === 'A')?.sales, 2_000_000)
assert.equal(rawMetrics.managers.find(row => row.name === 'A')?.reservedSales, 1_000_000)
assert.equal(rawMetrics.managers.find(row => row.name === 'A')?.expectedCommission, 40_000, 'Verified RAW 매출 contributes while an active manual subscription does not')
assert.equal(rawMetrics.partners.reduce((total, row) => total + row.sales, 0), rawMetrics.current.sales)
assert.equal(rawMetrics.partners.reduce((total, row) => total + row.reservedSales, 0), rawMetrics.current.reservedSales)
assert.equal(rawMetrics.partners.reduce((total, row) => total + row.expectedCommission, 0), rawMetrics.current.expectedCommission)
assert.equal(JSON.stringify(rawRows), rawBefore, 'Metrics do not mutate manual manager, status, amounts, or memo records')

const crossStatusRefund = buildExecutiveMetrics([
  lead('cross-status-refund', {
    purchaseType: '일시불', lumpSumAmount: 900_000,
    salesRawPeriods: { '2026-09': rawPeriod({
      confirmedAmount: -100_000, reservedAmount: 1_000_000, settlementBasisAmount: -100_000,
      eligibleConfirmedAmount: -100_000, eligibleReservedAmount: 1_000_000,
      returnAmount: -100_000,
    }) },
  }),
], '2026-09', '2026-10-04')
assert.equal(crossStatusRefund.current.sales, -100_000, 'Signed confirmed return offsets remain visible outside reserved sales')
assert.equal(crossStatusRefund.current.reservedSales, 1_000_000)
assert.equal(crossStatusRefund.current.expectedCommission, 0, 'Negative RAW 매출 yields no commission, even with a positive reservation balance')
assert.equal(executiveTotalSalesFor(crossStatusRefund.current), 900_000, 'Signed confirmed refunds offset pending money in the combined total')

const subscriptionRows = [lead('subscription-active', {
  manager: 'A', partnerName: '(주)아이패밀리에스씨', purchaseType: '구독', subscriptionAmount: 3000000,
  subscriptionRawPeriods: { '2026-09': {
    period: '2026-09', sourceHash: 'anonymous-subscription', importedAt: '2026-10-04',
    itemCount: 3, confirmedItemCount: 2, pendingItemCount: 1,
    confirmedBasisAmount: 2000000, pendingBasisAmount: 1000000, settlementBasisAmount: 2000000,
    eligibleConfirmedBasisAmount: 1500000, eligiblePendingBasisAmount: 1000000,
    includedStatuses: ['주문확정', '마감됨', '출하대기'], missingBasisItemCount: 1, rejectedProofItemCount: 1,
  } },
})]
const subscriptionBefore = JSON.stringify(subscriptionRows)
const subscriptionMetrics = buildExecutiveMetrics(subscriptionRows, '2026-09', '2026-10-04')
assert.equal(subscriptionMetrics.current.sales, 2000000)
assert.equal(subscriptionMetrics.current.reservedSales, 1000000)
assert.equal(executiveTotalSalesFor(subscriptionMetrics.current), 3000000, 'Subscription total includes confirmed membership basis plus shipment-waiting membership basis')
assert.equal(executiveTotalSalesFor(subscriptionMetrics.partners[0]), 3000000)
assert.equal(executiveTotalSalesFor(subscriptionMetrics.managers[0]), 3000000)
assert.equal(subscriptionMetrics.current.expectedCommission, 30000, 'Only the 마감됨 subtotal contributes to commission')
assert.equal(subscriptionMetrics.current.active, 1)
assert.equal(subscriptionMetrics.current.completed, 0, 'Subscription RAW does not change manually managed purchase completion')
assert.equal(subscriptionMetrics.managers[0].expectedCommission, 30000)
assert.equal(subscriptionMetrics.partners[0].expectedCommission, 30000)
assert.equal(JSON.stringify(subscriptionRows), subscriptionBefore)

const completionRows = [lead('business-completed', {
  status: '구매완료', manager: '판매 담당', managerEmployeeNo: '10001', purchaseType: '일시불', lumpSumAmount: 3500000,
  salesRawPeriods: { '2026-09': rawPeriod({ tentativeOrderCount: 1, tentativeAmount: 500000, eligibleTentativeAmount: 500000, settlementBasisAmount: 0, completedStatuses: ['주문확정', '예약', '가예약'] }) },
})]
const completionBefore = JSON.stringify(completionRows)
const completionMetrics = buildExecutiveMetrics(completionRows, '2026-09', '2026-10-04')
assert.equal(completionMetrics.current.completed, 1)
assert.equal(completionMetrics.current.sales, 3500000, 'All three business-completed order stages count toward the sale basis')
assert.equal(completionMetrics.current.reservedSales, 0, 'Reservation and tentative bases are not counted twice as pending')
assert.equal(executiveTotalSalesFor(completionMetrics.current), 3500000, 'Completed reservations and tentative orders are counted in sales only, never added again')
assert.equal(completionMetrics.current.expectedCommission, 0, '주문확정, 예약 and 가예약 sales do not create a 매출 commission basis')
assert.equal(completionMetrics.managers[0].name, '판매 담당')
assert.equal(completionMetrics.managers[0].assigned, 1)
assert.equal(completionMetrics.managers[0].sales, 3500000)
assert.equal(JSON.stringify(completionRows), completionBefore)

const commissionStatusRows = (['관리중', '구매완료', '상담 마감', '취소'] as const).map((status, index) => lead(`commission-status-${index}`, {
  status, manager: `담당 ${index}`, purchaseType: '일시불+구독', lumpSumAmount: 26, subscriptionAmount: 34,
  salesRawPeriods: { '2026-09': rawPeriod({ confirmedAmount: 26, reservedAmount: 0, settlementBasisAmount: 26, eligibleConfirmedAmount: 26, eligibleReservedAmount: 0 }) },
  subscriptionRawPeriods: { '2026-09': {
    period: '2026-09', sourceHash: 'anonymous-rounding-subscription', importedAt: '2026-10-07',
    itemCount: 1, confirmedItemCount: 1, pendingItemCount: 0,
    confirmedBasisAmount: 34, pendingBasisAmount: 0, settlementBasisAmount: 34, eligibleConfirmedBasisAmount: 34, eligiblePendingBasisAmount: 0,
    includedStatuses: ['마감됨'], missingBasisItemCount: 0, rejectedProofItemCount: 0,
  } },
}))
const commissionStatusBefore = JSON.stringify(commissionStatusRows)
const commissionStatusMetrics = buildExecutiveMetrics(commissionStatusRows, '2026-09', '2026-10-07')
assert.equal(commissionStatusMetrics.current.expectedCommission, 8, 'Every customer status uses whole-won component commissions, matching the purchase list')
assert.equal(commissionStatusMetrics.current.expectedCommission, commissionStatusRows.reduce((sum, item) => sum + expectedRebateFor(item), 0))
assert.ok(commissionStatusMetrics.managers.every(item => item.expectedCommission === 2), 'Manager totals use the same expected commission function')
assert.equal(commissionStatusMetrics.partners.reduce((sum, item) => sum + item.expectedCommission, 0), 8)
assert.equal(commissionStatusMetrics.current.completed, 1, 'Expected commission must not rewrite manually managed outcomes')
assert.equal(commissionStatusMetrics.current.active, 1)
assert.equal(commissionStatusMetrics.current.closed, 1)
assert.equal(commissionStatusMetrics.current.canceled, 1)
assert.equal(commissionStatusMetrics.current.sales, 240, 'Verified RAW sales remain separate from manually managed outcomes')
assert.equal(JSON.stringify(commissionStatusRows), commissionStatusBefore)

const linkedCommissionRows = commissionStatusRows.slice(0, 2).map(item => ({ ...item, caseGroupId: 'anonymous-rounding-couple' }))
const linkedCommissionMetrics = buildExecutiveMetrics(linkedCommissionRows, '2026-09', '2026-10-07')
assert.equal(linkedCommissionMetrics.current.cases, 1, 'Linked bride and groom still make one intake case')
assert.equal(linkedCommissionMetrics.current.customerCount, 1)
assert.equal(linkedCommissionMetrics.current.expectedCommission, 0, 'Different status or manager data needs one whole basis choice, never two fees')
assert.equal(linkedCommissionMetrics.current.basisRequiredCount, 1)
assert.ok(linkedCommissionMetrics.managers.every(item => item.expectedCommission === 0), 'Pending source data cannot be reselected through a manager filter')

const crossCompanyFinancialRows = linkedCommissionRows.map((item, index) => ({
  ...item,
  caseBasisLeadId: linkedCommissionRows[0].id,
  partnerName: index === 0 ? '(주)다이렉트컴즈' : '(주)아이패밀리에스씨',
  registeredAt: index === 0 ? '2026-09-30' : '2026-10-01',
  subscriptionAmount: 50,
  subscriptionRawPeriods: { '2026-09': {
    ...item.subscriptionRawPeriods!['2026-09'], itemCount: 2, pendingItemCount: 1,
    pendingBasisAmount: 16, eligiblePendingBasisAmount: 16,
  } },
}))
const crossCompanyFinancialBefore = JSON.stringify(crossCompanyFinancialRows)
const crossCompanyFinancialMetrics = buildExecutiveMetrics(crossCompanyFinancialRows, '2026-09', '2026-10-07')
assert.equal(crossCompanyFinancialMetrics.current.cases, 1)
assert.equal(crossCompanyFinancialMetrics.current.customerCount, 1)
assert.equal(crossCompanyFinancialMetrics.partners.length, 2)
for (const row of crossCompanyFinancialMetrics.partners) {
  const filteredCompany = buildExecutiveMetrics(crossCompanyFinancialRows, '2026-09', '2026-10-07', row.name)
  const { name, ...summary } = row
  assert.deepEqual(summary, filteredCompany.current, `${name} company row must match its filtered dashboard`)
  const chosenCompany = row.name === '(주) 다이렉트컴즈'
  assert.equal(row.sales, chosenCompany ? 60 : 0, 'Money is attributed only to the one selected basis company')
  assert.equal(row.reservedSales, chosenCompany ? 16 : 0)
  assert.equal(executiveTotalSalesFor(row), chosenCompany ? 76 : 0)
  assert.equal(row.expectedCommission, chosenCompany ? 2 : 0)
  assert.equal(buildExecutiveMetrics(crossCompanyFinancialRows, '2026-10', '2026-10-07', row.name).current.cases, 0, 'Filtering must retain the complete linked case original intake month')
}
for (const key of ['sales', 'reservedSales', 'expectedCommission', 'managementRecords'] as const) {
  assert.equal(crossCompanyFinancialMetrics.partners.reduce((sum, row) => sum + row[key], 0), crossCompanyFinancialMetrics.current[key], `Company ${key} totals must reconcile with the overall total`)
}
assert.equal(JSON.stringify(crossCompanyFinancialRows), crossCompanyFinancialBefore, 'Company scoping must not mutate customer records')
assert.equal(executiveTotalSalesFor(crossCompanyFinancialMetrics.current), 76)
assert.equal(crossCompanyFinancialMetrics.partners.reduce((sum, row) => sum + executiveTotalSalesFor(row), 0), 76, 'One chosen customer basis reconciles without A+B')
assert.equal(executiveTotalSalesFor(buildExecutiveMetrics(crossCompanyFinancialRows, '2026-10', '2026-10-07').current), 0, 'Later linked members do not move the combined total to a later month')

const commissionRankingRow = (name: string, expectedCommission: number, sales: number, reservedSales = 0) => Object.freeze({
  ...crossCompanyFinancialMetrics.partners[0], name, expectedCommission, sales, reservedSales,
})
const rankingRows = Object.freeze([
  commissionRankingRow('수수료 없는 업체', 0, 999999),
  commissionRankingRow('음수 수수료 업체', -1, 999999),
  commissionRankingRow('9원 업체', 9, 9),
  commissionRankingRow('100원 업체', 100, 100),
  commissionRankingRow('나 업체', 50, 200),
  commissionRankingRow('가 업체', 50, 200),
  commissionRankingRow('판매금액 우선 업체', 50, 300),
])
const rankingBefore = JSON.stringify(rankingRows)
const commissionTop3 = getTopCommissionPartners(rankingRows)
assert.equal(commissionTop3.length, 3, 'The commission ranking includes at most three companies')
assert.deepEqual(commissionTop3.map(row => row.name), ['100원 업체', '판매금액 우선 업체', '가 업체'], 'Sort numeric commission descending, then sales descending and Korean name ascending')
assert.ok(commissionTop3.every(row => row.expectedCommission > 0), 'Zero and negative commissions must not enter the ranking')
assert.deepEqual(getTopCommissionPartners(rankingRows.slice(0, 2)), [], 'No positive commission produces an empty ranking')
assert.deepEqual(getTopCommissionPartners(rankingRows.slice(2, 3)), [rankingRows[2]], 'A single positive company remains visible without padding')
assert.deepEqual(getTopCommissionPartners(rankingRows.slice(4, 6)).map(row => row.name), ['가 업체', '나 업체'], 'Equal commission and sales use stable Korean-name order')
assert.equal(JSON.stringify(rankingRows), rankingBefore, 'Ranking must not reorder or mutate its immutable input')
assert.strictEqual(commissionTop3[0], rankingRows[3], 'Ranked companies keep the original exact financial summary objects')
const pendingTieRows = Object.freeze([
  commissionRankingRow('수수료 우선 업체', 100, 1),
  commissionRankingRow('확정금액 큰 업체', 50, 300),
  commissionRankingRow('출하대기 포함 큰 업체', 50, 100, 250),
  commissionRankingRow('가 합계 동률 업체', 50, 50, 300),
])
const pendingTieBefore = JSON.stringify(pendingTieRows)
assert.deepEqual(getTopCommissionPartners(pendingTieRows).map(row => row.name), ['수수료 우선 업체', '가 합계 동률 업체', '출하대기 포함 큰 업체'], 'Commission stays the primary order; equal fees use total sales including pending money, then Korean name')
assert.equal(JSON.stringify(pendingTieRows), pendingTieBefore, 'Total-sales tie ranking must not reorder or mutate source summaries')

const referralRankingRow = (name: string, cases: number, changes: Partial<ExecutivePartnerSummary> = {}) => Object.freeze({
  ...crossCompanyFinancialMetrics.partners[0], name, cases, ...changes,
})
const referralRankingRows = Object.freeze([
  referralRankingRow('접수 4 업체', 4, { sales: 999999999, expectedCommission: 999999, completed: 4 }),
  referralRankingRow('접수 49 업체', 49, { sales: 0, reservedSales: 0, expectedCommission: 0, completed: 0 }),
  referralRankingRow('접수 20 업체', 20, { sales: 1, expectedCommission: 1, completed: 1 }),
  referralRankingRow('접수 3 업체', 3),
])
const referralRankingBefore = JSON.stringify(referralRankingRows)
const referralTop3 = getTopReferralPartners(referralRankingRows)
assert.deepEqual(referralTop3.map(row => row.cases), [49, 20, 4], 'Referral TOP3 uses numeric intake counts, not string, sales, commission or completion order')
assert.equal(referralTop3.length, 3)
for (const [index, inputIndex] of [1, 2, 0].entries()) assert.strictEqual(referralTop3[index], referralRankingRows[inputIndex], 'Referral ranking retains exact existing summary objects')
assert.equal(JSON.stringify(referralRankingRows), referralRankingBefore, 'Frozen referral inputs must not be reordered or mutated')

const referralTieRows = Object.freeze([
  referralRankingRow('나 업체', 4, { sales: 999999999, reservedSales: 999999, expectedCommission: 999999, completed: 4 }),
  referralRankingRow('가 업체', 4, { sales: 0, reservedSales: 0, expectedCommission: 0, completed: 0 }),
  referralRankingRow('다 업체', 4, { sales: 1, reservedSales: 1, expectedCommission: 1, completed: 1 }),
])
const referralTieBefore = JSON.stringify(referralTieRows)
assert.deepEqual(getTopReferralPartners(referralTieRows).map(row => row.name), ['가 업체', '나 업체', '다 업체'], 'Equal referral counts use only Korean name order, independent of money and completion')
assert.equal(JSON.stringify(referralTieRows), referralTieBefore)
const excludedReferralRows = Object.freeze([
  referralRankingRow('', 999), referralRankingRow('   ', 999),
  referralRankingRow('업체 미입력', 999), referralRankingRow(' 업체 미입력 ', 999),
  referralRankingRow('접수 없는 업체', 0), referralRankingRow('음수 접수 업체', -1),
])
assert.deepEqual(getTopReferralPartners(excludedReferralRows), [], 'Blank names, exact missing-company placeholder and nonpositive counts must be omitted')
assert.deepEqual(getTopReferralPartners([]), [], 'No companies produces no placeholder ranking rows')
assert.deepEqual(getTopReferralPartners([excludedReferralRows[0], referralRankingRows[0]]), [referralRankingRows[0]], 'A single real referring company remains visible without padding')
assert.deepEqual(getTopReferralPartners([referralRankingRows[0], referralRankingRows[2]]), [referralRankingRows[2], referralRankingRows[0]], 'Fewer than three companies stay correctly ordered without padding')

const linkedReferralBefore = JSON.stringify(crossPartnerCouple)
const augustReferringPartners = getTopReferralPartners(allPartnersAugust.partners)
assert.deepEqual(augustReferringPartners.map(row => row.name), ['A 업체', 'B 업체'], 'Companies tied on a linked intake case use Korean name order')
assert.ok(augustReferringPartners.every(row => row.cases === 1), 'Each company counts the linked intake case once, not the two customer records')
for (const row of augustReferringPartners) assert.strictEqual(row, allPartnersAugust.partners.find(original => original.name === row.name), 'Linked referral TOP3 uses the exact monthly company summary')
assert.deepEqual(getTopReferralPartners(partnerBAugust.partners), [partnerBAugust.partners[0]], 'Company scope retains the original August intake month for its later registered linked customer')
assert.deepEqual(getTopReferralPartners(partnerBSeptember.partners), [partnerBSeptember.partners[0]], 'September ranking includes only the separate September company case')
assert.equal(getTopReferralPartners(partnerBSeptember.partners)[0].cases, 1, 'The later August-linked customer cannot increase September referral counts')
assert.deepEqual(getTopReferralPartners(buildExecutiveMetrics(crossPartnerCouple, '2026-10', '2026-10-03', 'B 업체').partners), [], 'An empty scoped intake month has no referring companies')
assert.equal(JSON.stringify(crossPartnerCouple), linkedReferralBefore, 'Ranking never changes linked customer, company, registration, status or amounts')
for (const row of getTopReferralPartners(crossCompanyFinancialMetrics.partners)) {
  assert.strictEqual(row, crossCompanyFinancialMetrics.partners.find(original => original.name === row.name))
  assert.equal(row.cases, 1)
  const selected = row.name === '(주) 다이렉트컴즈'
  assert.equal(row.sales, selected ? 60 : 0)
  assert.equal(row.reservedSales, selected ? 16 : 0)
  assert.equal(row.expectedCommission, selected ? 2 : 0, 'Rankings cannot add an unchosen linked customer amount')
}
assert.deepEqual(getTopReferralPartners(buildExecutiveMetrics(crossCompanyFinancialRows, '2026-10', '2026-10-07').partners), [], 'Cross-month linked company referrals remain in their first intake month')

for (const row of getTopCommissionPartners(crossCompanyFinancialMetrics.partners)) {
  const original = crossCompanyFinancialMetrics.partners.find(item => item.name === row.name)!
  assert.strictEqual(row, original, 'The TOP3 card and company details use exactly the same metric row')
  assert.equal(row.expectedCommission, original.expectedCommission)
  assert.equal(row.sales, original.sales)
}

for (const status of ['관리중', '구매완료', '상담 마감', '취소'] as const) {
  const manualSubscription = lead(`manual-subscription-${status}`, { status, manager: '담당', purchaseType: '구독', subscriptionAmount: 100 })
  const manualMetrics = buildExecutiveMetrics([manualSubscription], '2026-09', '2026-10-07')
  assert.equal(manualMetrics.current.expectedCommission, expectedRebateFor(manualSubscription), 'Dashboard and purchase information use the same estimate for every status')
  assert.equal(manualMetrics.current.expectedCommission, status === '구매완료' ? 2 : 0, 'Only a completed manual subscription earns expected commission')
  assert.equal(manualMetrics.current.sales, status === '구매완료' ? 100 : 0, 'The existing manual sales-completion rule stays unchanged')
  assert.equal(manualMetrics.current.completed, status === '구매완료' ? 1 : 0)
}

for (const appointmentType of [undefined, '미선택'] as const) {
  const unprovenManual = lead('unproven-manual', { appointmentType, status: '구매완료', purchaseType: '일시불+구독', lumpSumAmount: 1000000, subscriptionAmount: 1000000 })
  const unprovenMetrics = buildExecutiveMetrics([unprovenManual], '2026-09', '2026-10-07')
  assert.equal(unprovenMetrics.current.expectedCommission, 0, 'The dashboard must not create manual referral commission for a non-partner appointment')
  assert.equal(unprovenMetrics.current.sales, 2000000, 'Existing customer sale reporting is independent of referral commission eligibility')
}

const totalSalesRankingRows = [
  lead('cash-ranking', { status: '구매완료', manager: 'A', partnerName: '일시불 합성 업체', purchaseType: '일시불', lumpSumAmount: 250000, deliveryScheduledDate: '2026-09-30',
    salesRawPeriods: { '2026-09': rawPeriod({ orderCount: 1, confirmedOrderCount: 1, reservedOrderCount: 0, confirmedAmount: 250000, reservedAmount: 0, settlementBasisAmount: 250000, eligibleConfirmedAmount: 250000, eligibleReservedAmount: 0 }) },
  }),
  lead('subscription-ranking', { status: '구매완료', manager: 'B', purchaseType: '구독', subscriptionAmount: 300000, deliveryScheduledDate: '2026-09-30',
    subscriptionRawPeriods: { '2026-09': { ...subscriptionRows[0].subscriptionRawPeriods!['2026-09'], confirmedBasisAmount: 100000, pendingBasisAmount: 200000, settlementBasisAmount: 100000, eligibleConfirmedBasisAmount: 100000, eligiblePendingBasisAmount: 200000 } },
  }),
  lead('prior-ranking', { registeredAt: '2026-08-31', status: '구매완료', manager: 'C', partnerName: '지난달 합성 업체', purchaseType: '일시불', lumpSumAmount: 900000, deliveryScheduledDate: '2026-08-31' }),
]
const totalSalesRankingBefore = JSON.stringify(totalSalesRankingRows)
const totalSalesRanking = buildExecutiveMetrics(totalSalesRankingRows, '2026-09', '2026-10-07')
assert.equal(totalSalesRanking.current.sales, 350000, 'Confirmed/completed sales semantics remain unchanged')
assert.equal(totalSalesRanking.current.reservedSales, 200000, 'Pending money remains separately available internally')
assert.equal(executiveTotalSalesFor(totalSalesRanking.current), 550000)
assert.equal(executiveTotalSalesFor(totalSalesRanking.previous), 900000, 'Combined current total cannot consume prior-month money')
assert.equal(totalSalesRanking.current.expectedCommission, 6500, 'Pending sales remain visible without entering the exact-status commission basis')
assert.equal(totalSalesRanking.current.completed, 2)
assert.deepEqual(totalSalesRanking.partners.map(row => row.name), ['(주) 다이렉트컴즈', '일시불 합성 업체'], 'Company revenue ordering includes pending subscription amounts')
assert.deepEqual(totalSalesRanking.managers.map(row => row.name), ['B', 'A'], 'Manager revenue ordering uses the same total-sales measure')
assert.equal(totalSalesRanking.partners.reduce((sum, row) => sum + executiveTotalSalesFor(row), 0), 550000)
assert.equal(totalSalesRanking.managers.reduce((sum, row) => sum + executiveTotalSalesFor(row), 0), 550000)
assert.equal(JSON.stringify(totalSalesRankingRows), totalSalesRankingBefore, 'Total-sales display and sorting preserve customer status, manager, delivery dates, raw evidence and current amounts')

const categoryKey = { '구매완료': 'completed', '관리중': 'active', '상담 마감': 'closed', '취소': 'canceled' } as const
for (const status of ['관리중', '구매완료', '상담 마감', '취소'] as const) {
  for (const excludedStatus of ['관리중', '구매완료', '상담 마감', '취소'] as const) {
    const selectedRows = [
      lead('excluded-earlier', { caseGroupId: 'selected-status', caseBasisLeadId: 'chosen-later', registeredAt: '2026-09-01', status: excludedStatus,
        purchaseType: '일시불', lumpSumAmount: 200000, visitScheduledDate: '2026-09-01' }),
      lead('chosen-later', { caseGroupId: 'selected-status', caseBasisLeadId: 'chosen-later', registeredAt: '2026-10-01', status, manager: '선택 담당',
        purchaseType: '일시불', lumpSumAmount: 100000, visitScheduledDate: '2026-09-02' }),
    ]
    const before = JSON.stringify(selectedRows)
    const selectedMetrics = buildExecutiveMetrics(selectedRows, '2026-09', '2026-10-19')
    assert.equal(selectedMetrics.current.cases, 1)
    assert.equal(selectedMetrics.current.customerCount, 1)
    assert.equal(selectedMetrics.current.basisRequiredCount, 0)
    for (const key of ['completed', 'active', 'closed', 'canceled'] as const) {
      assert.equal(selectedMetrics.current[key], key === categoryKey[status] ? 1 : 0, `Chosen ${status} owns the category; excluded ${excludedStatus} must not override it`)
      assert.equal(selectedMetrics.partners[0][key], selectedMetrics.current[key])
    }
    assert.deepEqual(selectedMetrics.managers.map(row => row.name), ['선택 담당'], 'An excluded member cannot create another manager or unassigned bucket')
    assert.equal(selectedMetrics.managers[0].assigned, 1)
    assert.equal(selectedMetrics.managers[0][categoryKey[status]], 1)
    assert.deepEqual(getExecutiveMonthCaseLeads(selectedRows, '2026-09').map(row => row.id), ['chosen-later'], 'Category drilldown returns the chosen original, even when an earlier member has the same status')
    assert.deepEqual(selectedMetrics.actions.unassigned, [], 'An unassigned excluded member cannot create a task for the selected assigned case')
    for (const action of ['overdue', 'stale'] as const) assert.deepEqual(selectedMetrics.actions[action].map(row => row.id), status === '관리중' ? ['chosen-later'] : [], `${action} uses only the chosen customer state and dates`)
    assert.equal(buildExecutiveMetrics(selectedRows, '2026-10', '2026-10-19').current.cases, 0, 'Basis selection does not move the original receipt month')
    assert.equal(JSON.stringify(selectedRows), before, 'Status aggregation does not rewrite the excluded original')
  }
}

const chosenEmptyRows = [
  lead('empty-chosen', { caseGroupId: 'empty-status', caseBasisLeadId: 'empty-chosen', status: '상담 마감', manager: '선택 담당' }),
  lead('empty-excluded', { caseGroupId: 'empty-status', caseBasisLeadId: 'empty-chosen', status: '구매완료', manager: '제외 담당' }),
]
const chosenEmptyMetrics = buildExecutiveMetrics(chosenEmptyRows, '2026-09', '2026-10-19')
assert.equal(chosenEmptyMetrics.current.closed, 1, 'A chosen empty-amount customer still determines the one operational category')
assert.equal(chosenEmptyMetrics.current.completed, 0)
assert.equal(chosenEmptyMetrics.current.missingAmounts, 0)
assert.deepEqual(chosenEmptyMetrics.managers.map(row => row.name), ['선택 담당'])

const mergedStatusRows = chosenEmptyRows.map(row => ({ ...row, caseMergeMemberIds: ['empty-chosen', 'empty-excluded'], purchaseType: '일시불' as const, lumpSumAmount: 100000,
  salesRawPeriods: { '2026-09': rawPeriod({ orderCount: 1, confirmedOrderCount: 1, reservedOrderCount: 0, confirmedAmount: 100000, reservedAmount: 0, settlementBasisAmount: 100000, eligibleConfirmedAmount: 100000, eligibleReservedAmount: 0 }) },
}))
const mergedStatusMetrics = buildExecutiveMetrics(mergedStatusRows, '2026-09', '2026-10-19')
assert.equal(mergedStatusMetrics.current.closed, 1, 'Explicit purchase-amount addition never combines both members operational statuses')
assert.equal(mergedStatusMetrics.current.completed, 0)
assert.equal(mergedStatusMetrics.current.expectedCommission, 4000, 'Status ownership must not undo an explicitly consented independent amount merge')

const selectedForeignRows = [
  lead('owned-chosen', { caseGroupId: 'selected-foreign', caseBasisLeadId: 'owned-chosen', partnerName: '선택 업체', registeredAt: '2026-09-30', manager: '선택 담당', status: '관리중',
    purchaseType: '일시불', lumpSumAmount: 100000, visitScheduledDate: '2026-09-01' }),
  lead('foreign-excluded', { caseGroupId: 'selected-foreign', caseBasisLeadId: 'owned-chosen', partnerName: '제외 업체', registeredAt: '2026-10-01', manager: '제외 담당', status: '구매완료',
    purchaseType: '일시불', lumpSumAmount: 200000 }),
]
const selectedForeignBefore = JSON.stringify(selectedForeignRows)
const selectedForeignGlobal = buildExecutiveMetrics(selectedForeignRows, '2026-09', '2026-10-19')
const excludedCompany = buildExecutiveMetrics(selectedForeignRows, '2026-09', '2026-10-19', '제외 업체')
assert.equal(selectedForeignGlobal.current.active, 1)
assert.equal(selectedForeignGlobal.current.completed, 0)
assert.equal(excludedCompany.current.cases, 1, 'An involved company keeps its own receipt count')
assert.equal(excludedCompany.current.customerCount, 1)
for (const key of ['completed', 'active', 'closed', 'canceled', 'completedCustomers', 'sales', 'reservedSales', 'expectedCommission'] as const) {
  assert.equal(excludedCompany.current[key], 0, `${key} cannot re-elect an excluded company member or disclose the foreign selected basis`)
}
assert.deepEqual(excludedCompany.managers, [], 'A foreign basis cannot be attributed to either the excluded or foreign manager under company scope')
assert.deepEqual(excludedCompany.actions, { unassigned: [], overdue: [], stale: [] })
assert.deepEqual(getExecutiveMonthCaseLeads(selectedForeignRows, '2026-09', '제외 업체'), [], 'Category drilldown must not return an excluded member under company scope')
assert.deepEqual(getExecutiveMonthLeads(selectedForeignRows, '2026-09', '제외 업체').map(row => row.id), ['foreign-excluded'], 'Original own-company rows remain available for inspection without becoming category representatives')
for (const key of ['completed', 'active', 'closed', 'canceled'] as const) assert.equal(selectedForeignGlobal.partners.reduce((sum, row) => sum + row[key], 0), selectedForeignGlobal.current[key], 'Cross-company categories reconcile to the single selected original')
assert.deepEqual(selectedForeignGlobal.managers.map(row => row.name), ['선택 담당'])
assert.equal(JSON.stringify(selectedForeignRows), selectedForeignBefore)


// Explicit manual visit completion ends all follow-up queues. It remains a
// separate fact from CRM purchase status, deliveries and financial source data.
const manualVisitBaseline = lead('manual-visit-complete', {
  registeredAt: '2026-09-03', visitScheduledDate: '2026-09-04', status: '관리중', visitState: '미정',
  purchaseType: '일시불', lumpSumAmount: 3_000_000,
  salesRawPeriods: { '2026-09': rawPeriod() },
  memoHistory: [{ id: 'manual-visit-memo', date: '2026-09-05', manager: '확인 담당', content: '기존 메모 보존' }],
})
const manualVisitComplete = { ...manualVisitBaseline, visitState: '구매완료' as const }
const beforeManualVisit = JSON.stringify(manualVisitComplete)
const withoutManualVisitCompletion = buildExecutiveMetrics([manualVisitBaseline], '2026-09', '2026-10-19')
const withManualVisitCompletion = buildExecutiveMetrics([manualVisitComplete], '2026-09', '2026-10-19')
for (const key of ['unassigned', 'overdue', 'stale'] as const) {
  assert.deepEqual(withoutManualVisitCompletion.actions[key].map(row => row.id), ['manual-visit-complete'])
  assert.deepEqual(withManualVisitCompletion.actions[key], [], key + ' does not reopen manager-completed visit follow-up')
}
assert.deepEqual(withManualVisitCompletion.current, withoutManualVisitCompletion.current, 'Manual visit completion changes neither customer categories nor RAW sales/commission totals')
assert.deepEqual(withManualVisitCompletion.partners, withoutManualVisitCompletion.partners)
assert.deepEqual(withManualVisitCompletion.managers, withoutManualVisitCompletion.managers)
assert.equal(withManualVisitCompletion.current.active, 1, 'Visit completion does not silently change managing status to purchase complete')
assert.equal(JSON.stringify(manualVisitComplete), beforeManualVisit, 'Manual amounts, source proofs and memos remain untouched')
const followupControls = [
  lead('pending-visit', { manager: '담당', visitScheduledDate: '2026-09-06', visitState: '예정' }),
  lead('missed-visit', { manager: '담당', visitScheduledDate: '2026-09-07', visitState: '미방문' }),
  ...(['관리중', '구매완료', '상담 마감', '취소'] as const).map((status, index) => lead('visit-done-status-' + index, {
    status, visitState: '구매완료', visitScheduledDate: '2026-09-01',
  })),
]
const controlActions = buildExecutiveMetrics(followupControls, '2026-09', '2026-10-19').actions
assert.deepEqual(controlActions.overdue.map(row => row.id), ['pending-visit', 'missed-visit'], 'Other pending/missed visits remain overdue; manual completion is finished for every customer status')
assert.deepEqual(controlActions.stale.map(row => row.id), ['pending-visit', 'missed-visit'])
assert.deepEqual(controlActions.unassigned, [])

console.log('Executive metrics: cohort, selected-basis-only categories, scoped drilldowns/actions/managers, combined total-sales display, lump-sum/subscription confirmed and pending bases, and commission passed.')

// The staff default follows the calendar, never the newest or a future source cohort.
assert.equal(getDefaultExecutiveMonth(rows, '2026-12-13'), '2026-12')
assert.equal(getDefaultExecutiveMonth([], '2026-12-13'), '2026-12')
assert.equal(getDefaultExecutiveMonth([...rows, lead('future-default', { registeredAt: '2027-02-01' })], '2026-12-13'), '2026-12')
assert.equal(getDefaultExecutiveMonth(rows, '2027-01-01'), '2027-01')
