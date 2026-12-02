import assert from 'node:assert/strict'
import { buildRawPastePlan, type RawPasteInput } from '../src/lib/rawPasteImport'
import type { Lead, SalesRawPeriod } from '../src/types'
import { expectedLumpSumRebateFor, hasOnlyCancelledOrdersFor } from '../src/lib/salesFinance'

const now = '2026-12-01T10:00:00.000Z'
const options = { now, sourceHash: 'a'.repeat(64), canManageAll: true }
const lead: Lead = { id: 'customer', customerName: '김**', phoneLast4: '1111', registeredAt: '2026-11-01', updatedAt: '2026-11-04', gender: '미입력', partnerName: '(주)아이니웨딩네트웍스', appointmentType: '이업종제휴', status: '구매완료', visitState: '방문', managerEmployeeNo: '12345', purchaseType: '일시불+구독', lumpSumAmount: 1500000, subscriptionAmount: 900000, deliveryScheduledDate: '2027-02', memoHistory: [{ id: 'memo', date: '2026-11-02', manager: '담당', content: '기존 수기 메모' }] }
const headers = ['주문번호','라인','주문일자','구매고객명','구매고객휴대폰번호','판매금액','판매경로1','판매경로2','주문상태','LGE배송요청일','판매수량','주문취소일','취소수량','판매사원','배송상태','주문구분']
const row = (values: Record<string,string> = {}) => headers.map(header => ({ 주문번호: 'S1', 라인: '1', 주문일자: '2026-11-07', 구매고객명: '김**', 구매고객휴대폰번호: '010-1234-1111', 판매금액: '1,000,000', 판매경로1: '고객인증서비스(웨딩)', 판매경로2: '웨딩박람회(내부)', 주문상태: '매출', LGE배송요청일: '2026-12-04', 판매수량: '5', 판매사원: '12345-담당', ...values } as Record<string,string>)[header] ?? '')
const input = (...rows: string[][]): RawPasteInput => ({kind:'lumpSum',period:'2026-11',completeMonth:true,text:[headers,...rows].map(cells=>cells.join('\t')).join('\r\n')})
const original = structuredClone(lead)
const plan = buildRawPastePlan(input(row(),row({라인:'2',판매금액:'500000',주문상태:'예약',LGE배송요청일:'2026-12-13'})),[lead],options)
assert.equal(plan.summary.ready,true)
assert.equal(plan.patches.length,1)
const fields = plan.patches[0].fields
assert.deepEqual(Object.keys(fields).sort(),['salesRawPeriods','updatedAt'],'True manually entered method amounts stay byte-for-byte unchanged')
const month = fields.salesRawPeriods!['2026-11']
assert.equal(month.confirmedAmount,1000000,'Line amounts already contain quantities; never multiply by 판매수량')
assert.equal(month.reservedAmount,500000)
assert.equal(month.settlementBasisAmount,1000000,'Reservations never become payable commission')
assert.deepEqual(month.lgeDeliveryRequestedDates,['2026-12-04','2026-12-13'])
assert.equal(expectedLumpSumRebateFor({...lead,...fields}),20000)
assert.deepEqual(lead,original,'Planner never changes any input, manual amount, memo or date')
assert.doesNotMatch(JSON.stringify(plan),/010-1234|S1|12345-담당/,'Full source phone/order/seller must not leave the planner')
const repeated = buildRawPastePlan(input(row(),row({라인:'2',판매금액:'500000',주문상태:'예약',LGE배송요청일:'2026-12-13'})),[{...lead,...fields}],{...options,now:'2026-12-02T10:00:00.000Z',sourceHash:'b'.repeat(64)})
assert.equal(repeated.patches.length,0,'Identical facts, different import time/hash, cause no writes')
assert.equal(repeated.summary.unchanged,1)
const duplicate = buildRawPastePlan(input(row(),row()),[lead],options)
assert.equal(duplicate.patches[0].fields.salesRawPeriods!['2026-11'].confirmedAmount,1000000)
const conflict = buildRawPastePlan(input(row(),row({판매금액:'999999'})),[lead],options)
assert.equal(conflict.summary.ready,false)
assert.equal(conflict.patches.length,0)
assert(conflict.issues.some(issue=>issue.code==='conflicting-order-line'&&issue.blocking))
for(const bad of [{...input(row()),completeMonth:false},input(row({주문일자:'2026-10-31'})),{...input(row()),text:'메모\n임의 정보'}])assert.equal(buildRawPastePlan(bad,[lead],options).summary.ready,false)
const partial = buildRawPastePlan(input(row()),[{...lead,...fields}],options)
assert.equal(partial.patches.length,0)
assert.match(partial.rows[0].reason!,/주문 행이 적/)
const foreign = buildRawPastePlan(input(row()),[lead],{...options,canManageAll:false,actorEmployeeNo:'54321'})
assert.equal(foreign.rows[0].disposition,'out-of-scope')
assert.equal(foreign.patches.length,0)
const mine = buildRawPastePlan(input(row()),[lead],{...options,canManageAll:false,actorEmployeeNo:'12345'})
assert.equal(mine.summary.ready,true)
const ambiguous = buildRawPastePlan(input(row()),[lead,{...lead,id:'other',managerEmployeeNo:'54321'}],{...options,canManageAll:false,actorEmployeeNo:'12345'})
assert.equal(ambiguous.patches.length,0,'Matching must use the entire customer set before manager scoping')
const groupLead = {...lead,caseGroupId:'case',caseBasisLeadId:'customer',lumpSumSourceId:'customer',subscriptionSourceId:'customer'}
const groupAlias = {...groupLead,id:'alias'}
const grouped = buildRawPastePlan(input(row()),[groupLead,groupAlias],options)
assert.equal(grouped.patches.length,2,'Resolved duplicate intake evidence updates together; source links remain unchanged')
assert(grouped.patches.every(patch=>Object.keys(patch.fields).every(key=>['salesRawPeriods','updatedAt'].includes(key))))
const cancel = buildRawPastePlan(input(row({주문상태:'취소됨'})),[lead],options)
const canceledLead={...lead,...cancel.patches[0].fields}
assert.equal(cancel.patches[0].fields.salesRawPeriods!['2026-11'].cancelledAmount,1000000)
assert.equal(hasOnlyCancelledOrdersFor(canceledLead,'lumpSum'),true)
assert.equal(expectedLumpSumRebateFor(canceledLead),0,'Canceled-only RAW cannot resurrect saved manual commission')
const otherMonth: SalesRawPeriod={...month,period:'2026-10',sourceHash:'c'.repeat(64)}
const retained=buildRawPastePlan(input(row()),[{...lead,salesRawPeriods:{'2026-10':otherMonth}},{...lead,id:'unrepresented',customerName:'박**',phoneLast4:'2222'}],options)
assert.deepEqual(retained.patches[0].fields.salesRawPeriods!['2026-10'],otherMonth)
assert.equal(retained.patches.length,1,'Absent customers are never cleared')
const subHeaders=['구매고객명','전화번호','주문일자','멤버십혜택기준금액','주문상태','BEST주문번호','BEST주문라인번호','판매경로1','판매경로2','배송요청일','계약상태','취소일자','물류상태']
const subRow=(values:Record<string,string>={})=>subHeaders.map(header=>({구매고객명:'김**',전화번호:'01012341111',주문일자:'2026-11-07',멤버십혜택기준금액:'900000',주문상태:'주문확정',BEST주문번호:'SUB1',BEST주문라인번호:'1',판매경로1:'고객인증서비스(웨딩)',판매경로2:'웨딩박람회(내부)',배송요청일:'2027-01-07',...values}as Record<string,string>)[header]??'')
const subInput=(...rows:string[][]):RawPasteInput=>({kind:'subscription',period:'2026-11',completeMonth:true,text:[subHeaders,...rows].map(cells=>cells.join('\t')).join('\n')})
const sub=buildRawPastePlan(subInput(subRow(),subRow({BEST주문라인번호:'2',주문상태:'취소',멤버십혜택기준금액:''})),[lead],options)
assert.equal(sub.summary.ready,true)
const subMonth=sub.patches[0].fields.subscriptionRawPeriods!['2026-11']
assert.equal(subMonth.confirmedBasisAmount,900000)
assert.equal(subMonth.cancelledItemCount,1)
assert.equal(subMonth.cancelledBasisAmount,undefined,'Never publish a partial canceled basis as a complete total')
assert.equal(subMonth.settlementBasisAmount,900000)
assert.deepEqual(subMonth.deliveryRequestedDates,['2027-01-07'])
const datedCancel=buildRawPastePlan(subInput(subRow({취소일자:'2026-11-12'})),[lead],options)
assert.equal(datedCancel.patches[0].fields.subscriptionRawPeriods!['2026-11'].cancelledItemCount,1,'Explicit cancellation date overrides an old active status')
assert.equal(datedCancel.patches[0].fields.subscriptionRawPeriods!['2026-11'].confirmedBasisAmount,0)
const reviewed=buildRawPastePlan(input(row()),[{...lead,subscriptionSettlementReview:{period:'2026-11',sourceHash:'d'.repeat(64),reviewedAt:now,confirmedBasisAmount:900000,pendingBasisAmount:0,partnerName:lead.partnerName}}],options)
assert.equal(reviewed.patches.length,0)
const oldRaw: SalesRawPeriod & {sourceRowCount:number} = { ...month, sourceRowCount:1, orderCount:1,confirmedOrderCount:1,reservedOrderCount:0,confirmedAmount:1000000,reservedAmount:0,eligibleConfirmedAmount:1000000,eligibleReservedAmount:0,settlementBasisAmount:1000000,sourceHash:'e'.repeat(64) }
const rawDerived: Lead={...lead,lumpSumAmount:1000000,salesRawPeriods:{'2026-11':oldRaw}}
const refresh=buildRawPastePlan(input(row({판매금액:'2000000'})),[rawDerived],options)
assert.equal(refresh.patches[0].fields.lumpSumAmount,2000000,'Previously RAW-derived amount follows the refreshed RAW total')
assert.equal(refresh.patches[0].fields.subscriptionAmount,undefined,'Other explicitly entered method amount never changes')
assert.equal(refresh.patches[0].fields.purchaseAmount,2900000)
assert.equal(expectedLumpSumRebateFor({...rawDerived,...refresh.patches[0].fields}),40000)
const rawGroup={...rawDerived,caseGroupId:'case',caseBasisLeadId:'customer',lumpSumSourceId:'customer',subscriptionSourceId:'customer'}
const rawAlias={...rawGroup,id:'alias'}
const refreshGroup=buildRawPastePlan(input(row({판매금액:'2000000'})),[rawGroup,rawAlias],options)
assert.equal(refreshGroup.patches.length,2)
assert(refreshGroup.patches.every(patch=>patch.fields.lumpSumAmount===2000000),'Approved same-identity aliases mirror only their previously RAW-derived numeric value')
const manualAgainstRaw={...rawDerived,lumpSumAmount:1750000}
const manualRefresh=buildRawPastePlan(input(row({판매금액:'2000000'})),[manualAgainstRaw],options)
assert.equal(manualRefresh.patches[0].fields.lumpSumAmount,undefined,'A true manual override never becomes a new RAW total')
assert.equal(manualRefresh.patches[0].fields.purchaseAmount,undefined)
const legacy={...rawDerived,purchaseType:'구독' as const,lumpSumAmount:undefined,subscriptionAmount:undefined,purchaseAmount:900000,salesRawPeriods:undefined}
const promoted=buildRawPastePlan(input(row()),[legacy],options)
assert.equal(promoted.patches[0].fields.purchaseType,'일시불+구독')
assert.equal(promoted.patches[0].fields.subscriptionAmount,900000,'Materialize exact legacy other-method fallback before changing purchase type')
assert.equal(promoted.patches[0].fields.purchaseAmount,1900000)
const gap = buildRawPastePlan(input(row(),row({주문번호:'GAP',구매고객명:'',구매고객휴대폰번호:''})),[lead],options)
assert.equal(gap.summary.ready,true,'An unrelated source row without identity does not block all other customers')
const sameParentGap=buildRawPastePlan(input(row(),row({라인:'2',구매고객명:'',구매고객휴대폰번호:''})),[lead],options)
assert.equal(sameParentGap.patches.length,0,'An identity gap in the same parent order holds the entire known customer')
const subGap=buildRawPastePlan(subInput(subRow(),subRow({BEST주문번호:'GAP',구매고객명:'',전화번호:''})),[lead],options)
assert.equal(subGap.summary.ready,true)
const subSameParentGap=buildRawPastePlan(subInput(subRow(),subRow({BEST주문라인번호:'2',구매고객명:'',전화번호:''})),[lead],options)
assert.equal(subSameParentGap.patches.length,0)
console.log('rawPasteImport: detail/sub parsing, scope, duplicates, partial protection, resolved aliases, canceled exclusion, immutable manual data and idempotency passed')

// Automatic scope replaces a checkbox with source comparison, never an invisible attestation.
const autoOptions = { ...options, validatedScope: 'detected-month' as const }
const autoInput = { ...input(row()), completeMonth: false }
assert.equal(buildRawPastePlan(autoInput, [lead], autoOptions).summary.updated, 1)
assert.equal(buildRawPastePlan(autoInput, [lead], options).summary.ready, false, 'Legacy mode still requires attestation')
const autoShort = buildRawPastePlan(autoInput, [{ ...lead, ...fields }], autoOptions)
assert.equal(autoShort.patches.length, 0)
assert.match(autoShort.rows[0].reason!, /주문 행이 적/)
const autoLower = buildRawPastePlan({ ...input(row({판매금액:'500000'})), completeMonth: false }, [rawDerived], autoOptions)
assert.equal(autoLower.patches.length, 0, 'Same line count cannot silently admit an unexplained amount decrease')
assert(autoLower.issues.some(issue => issue.code === 'unexplained-amount-reduction'))
const autoCancel = buildRawPastePlan({ ...input(row({주문상태:'취소됨'})), completeMonth: false }, [rawDerived], autoOptions)
assert.equal(autoCancel.patches.length, 1, 'Source-proven cancellation can be reviewed and applied')
assert(autoCancel.issues.some(issue => issue.code === 'cancelled-amount-reduction'))
assert.equal(autoCancel.rows[0].previousAmount, 1000000)
assert.equal(autoCancel.rows[0].newAmount, 0)

const weakCancellation = buildRawPastePlan({ ...input(row({판매금액:'500000'}), row({라인:'2',주문상태:'취소됨',판매금액:'100'})), completeMonth: false }, [rawDerived], autoOptions)
assert.equal(weakCancellation.patches.length, 0, 'A small cancellation cannot explain a larger unrelated decrease')
assert(weakCancellation.issues.some(issue => issue.code === 'unexplained-amount-reduction'))

const omittedCustomer = { ...rawDerived, id: 'omitted', customerName: '박**', phoneLast4: '2222' }
const unrelatedMonth = { ...omittedCustomer, id: 'other-month', phoneLast4: '3333', salesRawPeriods: { '2026-10': { ...oldRaw, period: '2026-10' } } }
const omissionReview = buildRawPastePlan(autoInput, [lead, omittedCustomer, unrelatedMonth], autoOptions)
assert.equal(omissionReview.patches.length, 1, 'Absent customer retains previous source and is never cleared')
assert.equal(omissionReview.rows.find(row => row.leadId === 'omitted')?.disposition, 'held')
assert.equal(omissionReview.rows.some(row => row.leadId === 'other-month'), false, 'Omissions only concern this source month and kind')
assert(omissionReview.issues.some(issue => issue.code === 'missing-existing-customers'))
const foreignOmission = buildRawPastePlan(autoInput, [{ ...omittedCustomer, managerEmployeeNo: 'other' }, lead], { ...autoOptions, canManageAll: false, actorEmployeeNo: '12345' })
assert.equal(foreignOmission.rows.some(row => row.leadId === 'omitted'), false, 'Foreign manager omissions are not exposed')

// Delivery evidence is a source-line fact, independent of expected fees and requested dates.
assert.equal(month.deliveryItemCount, 2)
assert.equal(month.deliveryCompletedItemCount, 1, '매출 proves its own delivered line; the reserved second line remains incomplete')
const sourceDelivery = buildRawPastePlan(input(
  row({ 라인: '1', 주문상태: '주문확정', 배송상태: '배송완료' }),
  row({ 라인: '2', 주문상태: '주문확정', 배송상태: '배송 예정' }),
  row({ 라인: '3', 주문상태: '취소됨', 배송상태: '배송완료' }),
  row({ 라인: '4', 판매금액: '1', 배송상태: '배송완료' }),
), [lead], options).patches[0].fields.salesRawPeriods!['2026-11']
assert.equal(sourceDelivery.deliveryItemCount, 2, 'Cancellation and one-won rows cannot become active delivery items')
assert.equal(sourceDelivery.deliveryCompletedItemCount, 1, 'Explicit 배송완료 is retained independently of original order confirmation')
assert.equal(cancel.patches[0].fields.salesRawPeriods!['2026-11'].deliveryItemCount, 0)
assert.equal(cancel.patches[0].fields.salesRawPeriods!['2026-11'].deliveryCompletedItemCount, 0)
const requestedOnly = buildRawPastePlan(input(row({ 주문상태: '주문확정', LGE배송요청일: '2020-01-01' })), [lead], options).patches[0].fields.salesRawPeriods!['2026-11']
assert.equal(requestedOnly.deliveryCompletedItemCount, 0, 'A past requested date never proves delivery')
const subscriptionDelivery = buildRawPastePlan(subInput(
  subRow({ BEST주문라인번호: '1', 주문상태: '마감됨', 물류상태: '' }),
  subRow({ BEST주문라인번호: '2', 주문상태: '주문확정', 물류상태: '배송완료' }),
  subRow({ BEST주문라인번호: '3', 주문상태: '취소됨', 물류상태: '배송완료' }),
  subRow({ BEST주문라인번호: '4', 멤버십혜택기준금액: '1', 물류상태: '배송완료' }),
  subRow({ BEST주문라인번호: '5', 주문상태: '출하대기', 물류상태: '인수' }),
), [lead], options).patches[0].fields.subscriptionRawPeriods!['2026-11']
assert.equal(subscriptionDelivery.deliveryItemCount, 3)
assert.equal(subscriptionDelivery.deliveryCompletedItemCount, 1, 'Only explicit 배송완료 qualifies; 마감됨 and 인수 are not inferred as delivery')
console.log('Source delivery evidence: active product rows, exact statuses, cancellations, returns, one-won and dates passed')

const returnedDelivery = buildRawPastePlan(input(row({ 판매금액: '-100000', 주문구분: '반품', 배송상태: '배송완료' })), [lead], options)
assert.equal(returnedDelivery.patches.length, 0, 'A refund requiring review never writes delivery-complete evidence')

// Customer cancellation does not prove source cancellation; new active order links need review.
const canceledCustomer: Lead = { ...lead, status: '취소' }
const canceledCustomerBefore = JSON.stringify(canceledCustomer)
for (const source of [input(row()), subInput(subRow())]) {
  const held = buildRawPastePlan(source, [canceledCustomer], options)
  assert.equal(held.patches.length, 0, 'A new active order cannot silently attach to a canceled selected customer')
  assert.equal(held.summary.held, 1)
  assert.match(held.rows[0].reason!, /취소된 고객의 활성 주문 연결/)
}
assert.equal(JSON.stringify(canceledCustomer), canceledCustomerBefore, 'Review holds preserve manual amounts, memos, dates and customer status')
const canceledSameCash: Lead = { ...lead, ...fields, status: '취소' }
const sameCanceledCash = buildRawPastePlan(input(row(), row({ 라인: '2', 판매금액: '500000', 주문상태: '예약', LGE배송요청일: '2026-12-13' })), [canceledSameCash], options)
assert.equal(sameCanceledCash.summary.unchanged, 1, 'Customer cancellation does not invalidate identical previously imported RAW')
assert.equal(sameCanceledCash.summary.held, 0)
const changedCanceledCash = buildRawPastePlan(input(row({ 판매금액: '2000000' })), [{ ...rawDerived, status: '취소' }], options)
assert.equal(changedCanceledCash.summary.held, 1, 'Positive refresh also requires confirmation for a canceled selected customer')
assert.equal(changedCanceledCash.patches.length, 0)
const initialSubscription = buildRawPastePlan(subInput(subRow()), [lead], options).patches[0].fields
const canceledSameSubscription: Lead = { ...lead, ...initialSubscription, status: '취소' }
assert.equal(buildRawPastePlan(subInput(subRow()), [canceledSameSubscription], options).summary.unchanged, 1)
const changedCanceledSubscription = buildRawPastePlan(subInput(subRow({ 멤버십혜택기준금액: '1000000' })), [canceledSameSubscription], options)
assert.equal(changedCanceledSubscription.summary.held, 1)
assert.equal(changedCanceledSubscription.patches.length, 0)
const cancellationCorrection = buildRawPastePlan({ ...input(row({ 주문상태: '취소됨' })), completeMonth: false }, [{ ...rawDerived, status: '취소' }], autoOptions)
assert.equal(cancellationCorrection.patches.length, 1, 'A proven cancellation with zero active cash basis is still imported')
assert.equal(cancellationCorrection.rows[0].newAmount, 0)
const subscriptionCancellationCorrection = buildRawPastePlan({ ...subInput(subRow({ 주문상태: '취소됨' })), completeMonth: false }, [canceledSameSubscription], autoOptions)
assert.equal(subscriptionCancellationCorrection.patches.length, 1, 'A proven cancellation with zero active subscription basis is still imported')
assert.equal(subscriptionCancellationCorrection.rows[0].newAmount, 0)
const activePrimaryCanceledAlias = buildRawPastePlan(input(row()), [groupLead, { ...groupAlias, status: '취소' }], options)
assert.equal(activePrimaryCanceledAlias.patches.length, 2, 'A canceled secondary mirror does not block the active selected case customer')
const canceledPrimaryActiveAlias = buildRawPastePlan(input(row()), [{ ...groupLead, status: '취소' }, groupAlias], options)
assert.equal(canceledPrimaryActiveAlias.patches.length, 0, 'The explicitly selected canceled primary controls the import review')
assert.equal(canceledPrimaryActiveAlias.summary.held, 1)
console.log('Canceled selected customer: new/changed active RAW held, identical RAW and source cancellations preserved, resolved primary status respected')
const primarySourceActive = [{ ...groupLead, caseBasisLeadId: 'alias' }, { ...groupAlias, caseBasisLeadId: 'alias', status: '취소' as const }]
const canceledSelectedAlias = buildRawPastePlan(input(row()), primarySourceActive, options)
assert.equal(canceledSelectedAlias.patches.length, 0, 'A canceled selected alias is held even when its source owner remains active')
const primarySourceCanceled = [{ ...groupLead, caseBasisLeadId: 'alias', status: '취소' as const }, { ...groupAlias, caseBasisLeadId: 'alias' }]
const activeSelectedAlias = buildRawPastePlan(input(row()), primarySourceCanceled, options)
assert.equal(activeSelectedAlias.patches.length, 2, 'An active selected alias uses its own status rather than the canceled secondary source owner status')
