import type { Lead, SalesRawPeriod, SubscriptionRawPeriod } from '../types'
import { customerIdentityKey, parseSalesRaw, readTsv, cashLgeDeliveryRequestedDatesFor, type SalesRawIssue, type SalesRawOrder, type SalesRawResult } from './salesRaw'
import { parseSubscriptionRaw, type SubscriptionRawItem, type SubscriptionRawResult } from './subscriptionRaw'
import { buildSalesMatchPlan } from './salesMatching'
import { buildSubscriptionMatchPlan } from './subscriptionMatching'
import { aggregateSalesChannels, aggregateSubscriptionChannels } from './salesChannels'
import { cashSettlementBasisFor, subscriptionSettlementBasisFor } from './settlementBasis'
import { cashPurchaseDateEvidenceFor, subscriptionPurchaseDateEvidenceFor, normalizePurchaseDate, saleDatesFromRows } from './purchaseDates'
import { isPartnerAppointmentType } from './partnerAppointments'
import { caseBasisFor } from './caseBasis'
import { canonicalPartnerName } from './partners'
import { purchaseAmountSourceFor } from './salesFinance'

export interface RawPasteInput { kind: 'lumpSum' | 'subscription'; period: string; text: string; completeMonth?: boolean }
export interface RawPasteOptions { now: string; sourceHash: string; actorEmployeeNo?: string; canManageAll?: boolean; validatedScope?: 'detected-month' }
export interface RawPasteIssue extends SalesRawIssue { blocking: boolean }
export interface RawPasteRow {
  customerName: string; phoneLast4: string; partnerName?: string; leadId?: string
  disposition: 'update' | 'unchanged' | 'held' | 'unmatched' | 'out-of-scope'
  reason?: string; previousAmount?: number; newAmount?: number
}
export interface RawPastePatch { leadId: string; fields: Pick<Lead, 'updatedAt'> & Pick<Partial<Lead>, 'salesRawPeriods' | 'subscriptionRawPeriods' | 'lumpSumAmount' | 'subscriptionAmount' | 'purchaseAmount' | 'purchaseType'> }
export interface RawPastePlan {
  patches: RawPastePatch[]; rows: RawPasteRow[]; issues: RawPasteIssue[]
  summary: { inputRows: number; customers: number; updated: number; unchanged: number; held: number; unmatched: number; outOfScope: number; errorCount: number; warningCount: number; ready: boolean }
}
type SourcePeriod = (SalesRawPeriod | SubscriptionRawPeriod) & { sourceRowCount?: number }
type CashLine = { reference: string; parent: string; identity: string; sourceStatus: string; excluded: boolean; amount: number | null; rowNumber: number }
type ParsedSource = { cash?: SalesRawResult; subscription?: SubscriptionRawResult; cashLines: CashLine[]; issues: SalesRawIssue[]; inputRows: number; blocked: Set<string>; sourceCounts: Map<string, number> }
const normalizedHeader = (value: string) => value.normalize('NFKC').replace(/[\s\uFEFF"']/g, '')
const validPeriod = (value: string) => /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(value)
const integer = (value: string): number | null => {
  const text = value.trim(); if (!text) return null
  const number = Number(text.replace(/[\s,₩원()]/g, '')) * (/^\(.*\)$/.test(text) ? -1 : 1)
  return /^-?\d+$/.test(text.replace(/[\s,₩원()]/g, '')) && Number.isSafeInteger(number) ? number : null
}
const quote = (value: unknown) => /[\t\r\n"]/.test(String(value)) ? '"' + String(value).replaceAll('"', '""') + '"' : String(value)
const tsv = (rows: unknown[][]) => rows.map(row => row.map(quote).join('\t')).join('\n')
const stable = (value: unknown): string => JSON.stringify(value, (_key, item) => item && typeof item === 'object' && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item)
const same = (left: unknown, right: unknown) => stable(left) === stable(right)
const sourceAmount = (period?: SourcePeriod): number | undefined => !period ? undefined : 'confirmedAmount' in period
  ? period.confirmedAmount + period.reservedAmount + (period.tentativeAmount ?? 0) : period.confirmedBasisAmount + period.pendingBasisAmount
const requiredDetail = ['주문번호', '라인', '주문일자', '구매고객명', '구매고객휴대폰번호', '판매금액', '판매경로1', '판매경로2', '주문상태']
const requiredCash = ['주문번호', '고객명', '핸드폰번호', '판매금액', '판매경로1', '판매경로2', '주문확정여부']
const requiredSubscription = ['구매고객명', '전화번호', '주문일자', '멤버십혜택기준금액', '주문상태']

/** Original clipboard text, signatures and order identifiers exist in this call only. */
function parseSource(input: RawPasteInput): ParsedSource {
  const parsed = readTsv(input.text)
  const issues = [...parsed.issues]
  const expected = input.kind === 'subscription' ? [requiredSubscription] : [requiredDetail, requiredCash]
  const headerIndex = parsed.records.findIndex((record, index) => index < 20 && expected.some(columns => columns.every(column => record.fields.map(normalizedHeader).includes(column))))
  const empty: ParsedSource = { cashLines: [], issues, inputRows: 0, blocked: new Set(), sourceCounts: new Map() }
  if (headerIndex < 0) { issues.push({ severity: 'error', code: 'missing-columns', message: '판매 엑셀의 제목 행부터 전체 열을 함께 복사해주세요.' }); return empty }
  const header = parsed.records[headerIndex].fields.map(normalizedHeader)
  if (header.some((name, index) => name && header.indexOf(name) !== index)) { issues.push({ severity: 'error', code: 'duplicate-columns', message: '열 제목이 중복되어 자료를 구분할 수 없습니다.' }); return empty }
  const detail = input.kind === 'lumpSum' && requiredDetail.every(column => header.includes(column))
  const rows: { fields: string[]; line: number }[] = []
  let footerTotal: number | undefined
  for (const record of parsed.records.slice(headerIndex + 1)) {
    if (record.fields.length !== header.length) { issues.push({ severity: 'error', code: 'column-count', rowNumber: record.line, message: '제목과 열 개수가 다릅니다. 전체 열을 다시 복사해주세요.' }); continue }
    const field = (name: string) => (record.fields[header.indexOf(name)] ?? '').trim()
    const identityEmpty = input.kind === 'subscription' ? !field('구매고객명') && !field('전화번호') && !field('BEST주문번호') && !field('LGE주문번호') && !field('계약번호') : !field(detail ? '구매고객명' : '고객명') && !field('주문번호')
    const footer = identityEmpty && (record.fields.some(value => /^(합계|총계|총합계)$/.test(value.trim())) || input.kind === 'subscription' && !field('주문일자') && integer(field('멤버십혜택기준금액')) !== null)
    if (footer) {
      const total = integer(field(input.kind === 'subscription' ? '멤버십혜택기준금액' : '판매금액'))
      if (total !== null && footerTotal === undefined) footerTotal = total
      else issues.push({ severity: 'error', code: 'invalid-total', rowNumber: record.line, message: '합계 행을 확인해주세요.' })
      continue
    }
    rows.push(record)
  }
  empty.inputRows = rows.length
  if (!rows.length) issues.push({ severity: 'error', code: 'empty-source', message: '붙여넣은 판매 자료가 없습니다.' })
  if (rows.length > 20000) issues.push({ severity: 'error', code: 'too-many-rows', message: '한 번에 20,000행까지 확인할 수 있습니다.' })
  if (footerTotal !== undefined) {
    const sum = rows.reduce((total, row) => total + (integer(row.fields[header.indexOf(input.kind === 'subscription' ? '멤버십혜택기준금액' : '판매금액')] ?? '') ?? 0), 0)
    if (sum !== footerTotal) issues.push({ severity: 'error', code: 'total-mismatch', message: '복사한 금액의 합계가 엑셀 합계와 다릅니다. 월 전체 자료를 다시 복사해주세요.' })
  }
  const detailRows: unknown[][] = [['주문번호', '고객명', '핸드폰번호', '판매금액', '판매경로1', '판매경로2', '주문확정여부', '판매사원', '주문일자', '판매확정일', '주문구분', '원주문번호', '판매일', '원본주문상태', 'LGE배송요청일', '원본배송상태']]
  const seen = new Map<string, { signature: string; identity: string }>()
  const conflicts = new Set<string>()
  const acceptedRows: string[][] = []
  const gapParents = new Set<string>()
  const subscriptionParents = new Map<string, Set<string>>()
  const subscriptionParent = (field: (name: string) => string) => { const pairs = [['BEST주문번호','BEST주문라인번호'],['LGE주문번호','LGE주문라인번호'],['계약번호','CSMS계약라인번호']]; const index = pairs.findIndex(pair => pair.every(name => !!field(name))); return index < 0 ? '' : index + ':' + field(pairs[index][0]) }
  for (const record of rows) {
    const field = (name: string) => (record.fields[header.indexOf(name)] ?? '').trim()
    const phoneColumn = input.kind === 'subscription' ? '전화번호' : detail ? '구매고객휴대폰번호' : '핸드폰번호'
    const phone = field(phoneColumn)
    const validPhone = /^[+()\d\s.*＊-]+$/.test(phone) && phone.replace(/\D/g, '').length >= 4
    if (phone && !validPhone) { record.fields[header.indexOf(phoneColumn)] = ''; issues.push({ severity: 'warning', code: 'invalid-phone-format', rowNumber: record.line, message: '전화번호가 지수·문자 형식으로 표시된 행은 고객을 연결하지 않습니다.' }) }
    const identity = customerIdentityKey(field(input.kind === 'subscription' || detail ? '구매고객명' : '고객명'), validPhone ? phone : '')
    const orderDate = normalizePurchaseDate(field('주문일자'))
    if (!orderDate || orderDate.slice(0, 7) !== input.period) { issues.push({ severity: 'error', code: 'wrong-period', rowNumber: record.line, message: '선택한 월과 주문일자가 다른 행이 있습니다.' }); if (identity) empty.blocked.add(identity) }
    if (!detail) {
      if (input.kind === 'subscription') { const parent = subscriptionParent(field); if (!identity && parent) gapParents.add(parent); if (identity && parent) { const identities = subscriptionParents.get(parent) ?? new Set<string>(); identities.add(identity); subscriptionParents.set(parent, identities) } }
      acceptedRows.push(record.fields); continue
    }
    const parent = field('주문번호'), line = field('라인')
    const reference = JSON.stringify([parent, line])
    if (!parent || !line) { issues.push({ severity: 'error', code: 'missing-line-reference', rowNumber: record.line, message: '주문번호와 제품 라인번호가 필요합니다.' }); if (identity) empty.blocked.add(identity); continue }
    const previous = seen.get(reference), signature = stable(record.fields.map(value => value.trim()))
    if (previous) {
      if (previous.signature !== signature) { conflicts.add(reference); empty.blocked.add(identity); empty.blocked.add(previous.identity); issues.push({ severity: 'error', code: 'conflicting-order-line', rowNumber: record.line, message: '같은 주문 제품의 내용이 서로 다릅니다.' }) }
      else issues.push({ severity: 'warning', code: 'duplicate-order-line', rowNumber: record.line, message: '같은 주문 제품은 한 번만 집계합니다.' })
      continue
    }
    seen.set(reference, { signature, identity })
    const status = field('주문상태'), amount = integer(field('판매금액'))
    const excluded = /^(취소됨|취소)$/.test(status)
    empty.cashLines.push({ reference, parent, identity, sourceStatus: status, excluded, amount, rowNumber: record.line })
    if (!identity) { gapParents.add(parent); issues.push({ severity: 'warning', code: 'invalid-identity', rowNumber: record.line, message: '고객을 식별할 수 없는 행은 제외하고, 같은 주문의 고객은 반영을 보류합니다.' }); continue }
    if (amount === null || !orderDate) { empty.blocked.add(identity); issues.push({ severity: 'error', code: 'invalid-detail-line', rowNumber: record.line, message: '판매금액·주문일자를 확인해주세요.' }); continue }
    if (!['매출', '주문확정', '확정', '예약', '가예약', '취소됨', '취소'].includes(status)) { empty.blocked.add(identity); issues.push({ severity: 'warning', code: 'unknown-order-status', rowNumber: record.line, message: '확인되지 않은 주문상태의 고객은 반영을 보류합니다.' }); continue }
    if (!excluded && (field('주문취소일') || (integer(field('취소수량')) ?? 0) !== 0)) { empty.blocked.add(identity); issues.push({ severity: 'warning', code: 'cancellation-signal', rowNumber: record.line, message: '취소 기록과 주문상태가 달라 고객 반영을 보류합니다.' }); continue }
    if (excluded) continue
    const original = field('원주문번호'), originalLine = field('원주문라인')
    detailRows.push([reference, field('구매고객명'), field('구매고객휴대폰번호'), field('판매금액'), field('판매경로1'), field('판매경로2'), ['매출', '주문확정', '확정'].includes(status) ? '주문확정' : status, field('판매사원'), orderDate, field('판매확정일'), field('주문구분'), original && originalLine ? JSON.stringify([original, originalLine]) : '', field('판매일') || field('판매일자'), status, normalizePurchaseDate(field('LGE배송요청일')) || '', field('배송상태') || field('물류상태') || field('LGE주문상태') || field('물류주문상태')])
  }
  if (input.kind === 'lumpSum') {
    empty.cash = parseSalesRaw(tsv(detail ? detailRows : [header, ...acceptedRows]))
    issues.push(...empty.cash.issues)
    if (!detail) for (const order of empty.cash.orders) empty.cashLines.push({ reference: order.orderReference, parent: order.orderReference, identity: order.identityKey, sourceStatus: order.sourceOrderStatus || order.orderStatusLabel, excluded: false, amount: order.saleAmount, rowNumber: order.rowNumber })
    for (const line of empty.cashLines) if (gapParents.has(line.parent) && line.identity) empty.blocked.add(line.identity)
    for (const line of empty.cashLines) if (!conflicts.has(line.reference) && line.identity && line.amount !== 1) empty.sourceCounts.set(line.identity, (empty.sourceCounts.get(line.identity) ?? 0) + 1)
  } else {
    empty.subscription = parseSubscriptionRaw(tsv([header, ...acceptedRows]), { confirmedStatuses: ['주문확정', '마감됨'], reservedStatuses: ['출하대기', '예약'], excludedStatuses: ['취소됨', '취소', '가예약', '출고됨'] })
    issues.push(...empty.subscription.issues.map(issue => issue.code === 'invalid-identity' ? { ...issue, severity: 'warning' as const, message: '고객을 식별할 수 없는 행은 제외하고, 같은 주문의 고객은 반영을 보류합니다.' } : issue))
    for (const parent of gapParents) for (const identity of subscriptionParents.get(parent) ?? []) empty.blocked.add(identity)
    for (const item of empty.subscription.items) if (item.membershipBenefitBasisAmount !== 1) empty.sourceCounts.set(item.identityKey, (empty.sourceCounts.get(item.identityKey) ?? 0) + 1)
  }
  return empty
}

function cashPeriod(orders: SalesRawOrder[], lines: CashLine[], input: RawPasteInput, options: RawPasteOptions, sourceRowCount: number): SourcePeriod {
  const confirmed = orders.filter(order => order.orderStatus === '확정' && order.saleAmount !== 1)
  const reserved = orders.filter(order => order.orderStatus === '예약' && order.saleAmount !== 1)
  const tentative = orders.filter(order => order.orderStatus === '가예약' && order.saleAmount !== 1)
  const sum = (rows: SalesRawOrder[], eligible = false) => rows.reduce((total, order) => total + (!eligible || order.commissionEligible ? order.saleAmount : 0), 0)
  const canceled = lines.filter(line => line.excluded && line.amount !== 1)
  const dates = cashLgeDeliveryRequestedDatesFor(orders), saleDates = saleDatesFromRows(orders), evidence = cashPurchaseDateEvidenceFor(orders)
  const deliveryItems = orders.filter(order => ['확정', '예약', '가예약'].includes(order.orderStatus) && order.saleAmount > 1 && !order.isReturnOrRefund)
  const deliveredItems = deliveryItems.filter(order => order.sourceOrderStatus === '매출' || order.sourceOrderStatus === '배송완료' || order.sourceDeliveryStatus === '배송완료')
  return { period: input.period, sourceHash: options.sourceHash, importedAt: options.now, sourceRowCount,
    deliveryItemCount: deliveryItems.length, deliveryCompletedItemCount: deliveredItems.length,
    orderCount: confirmed.length + reserved.length + tentative.length, confirmedOrderCount: confirmed.length, reservedOrderCount: reserved.length, tentativeOrderCount: tentative.length,
    confirmedAmount: sum(confirmed), reservedAmount: sum(reserved), tentativeAmount: sum(tentative),
    eligibleConfirmedAmount: sum(confirmed, true), eligibleReservedAmount: sum(reserved, true), eligibleTentativeAmount: sum(tentative, true),
    settlementBasisAmount: cashSettlementBasisFor(orders), completedStatuses: ['주문확정', '예약', '가예약'], returnAmount: orders.filter(order => order.isReturnOrRefund || order.saleAmount < 0).reduce((total, order) => total + order.saleAmount, 0),
    cancelledOrderCount: new Set(canceled.map(line => line.parent)).size, ...(canceled.every(line => line.amount !== null && line.amount >= 0) ? { cancelledAmount: canceled.reduce((sum, line) => sum + (line.amount ?? 0), 0) } : {}),
    channels: aggregateSalesChannels(orders), ...(dates.length ? { lgeDeliveryRequestedDates: dates } : {}), ...(saleDates.length ? { saleDates } : {}), ...(evidence.length ? { purchaseDateEvidence: evidence } : {}) }
}
function subscriptionPeriod(items: SubscriptionRawItem[], input: RawPasteInput, options: RawPasteOptions, sourceRowCount: number): SourcePeriod {
  const admitted = items.filter(item => ['confirmed', 'reserved'].includes(item.statusDisposition) && item.membershipBenefitBasisAmount !== 1)
  const confirmed = admitted.filter(item => item.statusDisposition === 'confirmed'), pending = admitted.filter(item => item.statusDisposition === 'reserved')
  const sum = (rows: SubscriptionRawItem[], eligible = false) => rows.reduce((total, item) => total + (!eligible || item.commissionChannelEligible ? item.membershipBenefitBasisAmount ?? 0 : 0), 0)
  const canceled = items.filter(item => item.statusDisposition === 'excluded' && !['가예약', '출고됨'].includes(item.orderStatusLabel) && item.membershipBenefitBasisAmount !== 1)
  const dates = [...new Set(admitted.filter(item => !item.hasBlockingIssue && !item.hasReviewRequired && (item.membershipBenefitBasisAmount ?? 0) > 1).map(item => item.deliveryRequestedDate).filter((date): date is string => !!date && date !== '9999-12-31'))].sort()
  const saleDates = saleDatesFromRows(admitted), evidence = subscriptionPurchaseDateEvidenceFor(admitted)
  const deliveryItems = admitted.filter(item => !item.hasBlockingIssue && !item.hasReviewRequired && (item.membershipBenefitBasisAmount ?? 0) > 1)
  const deliveredItems = deliveryItems.filter(item => item.logisticsStatusLabel === '배송완료')
  return { period: input.period, sourceHash: options.sourceHash, importedAt: options.now, sourceRowCount,
    deliveryItemCount: deliveryItems.length, deliveryCompletedItemCount: deliveredItems.length,
    itemCount: admitted.length, confirmedItemCount: confirmed.length, pendingItemCount: pending.length,
    confirmedBasisAmount: sum(confirmed), pendingBasisAmount: sum(pending), eligibleConfirmedBasisAmount: sum(confirmed, true), eligiblePendingBasisAmount: sum(pending, true),
    settlementBasisAmount: subscriptionSettlementBasisFor(admitted), includedStatuses: ['주문확정', '마감됨', '출하대기', ...(items.some(item => item.orderStatusLabel === '예약') ? ['예약'] : [])],
    missingBasisItemCount: admitted.filter(item => item.membershipBenefitBasisAmount === null).length, rejectedProofItemCount: admitted.filter(item => item.isEvidenceRejected).length,
    cancelledItemCount: canceled.length, ...(canceled.every(item => item.membershipBenefitBasisAmount !== null && !item.basisAmountInvalid) ? { cancelledBasisAmount: sum(canceled) } : {}),
    channels: aggregateSubscriptionChannels(admitted), ...(dates.length ? { deliveryRequestedDates: dates } : {}), ...(saleDates.length ? { saleDates } : {}), ...(evidence.length ? { purchaseDateEvidence: evidence } : {}) }
}

function derivedAmountFields(lead: Lead, kind: RawPasteInput['kind'], periods: Record<string, SalesRawPeriod> | Record<string, SubscriptionRawPeriod>): Pick<Partial<Lead>, 'lumpSumAmount' | 'subscriptionAmount' | 'purchaseAmount' | 'purchaseType'> | undefined {
  const before = purchaseAmountSourceFor(lead, kind)
  if (before.kind === 'manual') return {}
  const amounts = Object.values(periods).map(period => sourceAmount(period))
  if (amounts.some(amount => amount === undefined || !Number.isSafeInteger(amount))) return undefined
  const amount = Math.max(0, amounts.reduce<number>((sum, value) => sum + (value ?? 0), 0))
  if (!Number.isSafeInteger(amount)) return undefined
  const own = (kind: RawPasteInput['kind']) => kind === 'lumpSum' ? lead.lumpSumAmount ?? (lead.purchaseType === '일시불' ? lead.purchaseAmount : undefined) : lead.subscriptionAmount ?? (lead.purchaseType === '구독' ? lead.purchaseAmount : undefined)
  const lumpSum = kind === 'lumpSum' ? amount : own('lumpSum'), subscription = kind === 'subscription' ? amount : own('subscription')
  if ([lumpSum, subscription].some(value => value !== undefined && (!Number.isSafeInteger(value) || value < 0))) return undefined
  // An unexplained old combined total cannot safely be split into two methods.
  if (lead.purchaseType === '일시불+구독' && lead.purchaseAmount !== undefined && lead.lumpSumAmount === undefined && lead.subscriptionAmount === undefined) return undefined
  const fields: Pick<Partial<Lead>, 'lumpSumAmount' | 'subscriptionAmount' | 'purchaseAmount' | 'purchaseType'> = {}
  if (lumpSum !== undefined && lead.lumpSumAmount !== lumpSum) fields.lumpSumAmount = lumpSum
  if (subscription !== undefined && lead.subscriptionAmount !== subscription) fields.subscriptionAmount = subscription
  const type = lumpSum !== undefined && subscription !== undefined ? '일시불+구독' : lumpSum !== undefined ? '일시불' : subscription !== undefined ? '구독' : '미선택'
  const total = (lumpSum ?? 0) + (subscription ?? 0)
  if (!Number.isSafeInteger(total)) return undefined
  if (lead.purchaseType !== type) fields.purchaseType = type
  if (lead.purchaseAmount !== total) fields.purchaseAmount = total
  return fields
}

/** Safe monthly replacement for represented customers only. Caller authenticates and atomically checks revisions. */
export function buildRawPastePlan(input: RawPasteInput, leads: readonly Lead[], options: RawPasteOptions): RawPastePlan {
  const result: RawPastePlan = { patches: [], rows: [], issues: [], summary: { inputRows: 0, customers: 0, updated: 0, unchanged: 0, held: 0, unmatched: 0, outOfScope: 0, errorCount: 0, warningCount: 0, ready: false } }
  const invalid = (code: string, message: string) => result.issues.push({ severity: 'error', blocking: true, code, message })
  if (!input || !['lumpSum', 'subscription'].includes(input.kind) || !validPeriod(input.period) || typeof input.text !== 'string' || input.text.length > 4000000) invalid('invalid-input', '판매 자료와 선택한 월을 확인해주세요.')
  if (input.completeMonth !== true && options?.validatedScope !== 'detected-month') invalid('complete-month-required', '선택한 월 전체 자료를 복사했는지 확인해주세요.')
  if (!options || !/^[a-f0-9]{64}$/.test(options.sourceHash ?? '') || typeof options.now !== 'string' || !Number.isFinite(Date.parse(options.now))) invalid('invalid-source', '판매 자료 확인을 다시 진행해주세요.')
  if (!options.canManageAll && !options.actorEmployeeNo) invalid('missing-actor', '다시 로그인한 뒤 판매 자료를 확인해주세요.')
  if (new Set(leads.map(lead => lead.id)).size !== leads.length) invalid('duplicate-lead-id', '고객 목록을 새로 불러온 뒤 다시 확인해주세요.')
  if (!result.issues.length) {
    const source = parseSource(input)
    result.summary.inputRows = source.inputRows
    result.issues.push(...source.issues.map(issue => ({ ...issue, blocking: issue.severity === 'error' })))
    const cashPlan = source.cash ? buildSalesMatchPlan(source.cash, [...leads]) : undefined
    const subPlan = source.subscription ? buildSubscriptionMatchPlan(source.subscription, [...leads]) : undefined
    const identityKeys = new Set([...source.sourceCounts.keys(), ...(source.cash?.customers.map(customer => customer.identityKey) ?? []), ...(source.subscription?.customers.map(customer => customer.identityKey) ?? [])])
    for (const identity of identityKeys) {
      const [customerName, phoneLast4] = identity.split('|')
      const candidates = leads.filter(lead => customerIdentityKey(lead.customerName, lead.phoneLast4) === identity)
      const row: RawPasteRow = { customerName, phoneLast4, disposition: 'held' }
      result.rows.push(row)
      if (!candidates.length) { row.disposition = 'unmatched'; row.reason = '등록된 제휴 고객이 없습니다.'; continue }
      let lead = candidates[0]
      let customerStatus = lead.status
      let targets = [lead]
      if (candidates.length > 1 || lead.caseGroupId) {
        const groupId = candidates[0].caseGroupId
        const members = groupId ? leads.filter(member => member.caseGroupId === groupId) : []
        const selection = members.length ? caseBasisFor(members) : undefined
        const company = canonicalPartnerName(candidates[0].partnerName)
        const sourceKey = input.kind === 'lumpSum' ? 'lumpSumSourceId' : 'subscriptionSourceId'
        const selectedSourceId = selection?.basis?.[sourceKey] || selection?.basis?.id
        const owners = candidates.filter(candidate => !candidate[sourceKey] || candidate[sourceKey] === candidate.id)
        const sourceOwner = candidates.find(candidate => candidate.id === selectedSourceId) || (owners.length === 1 ? owners[0] : undefined)
        if (!groupId || members.length < 2 || selection?.status !== 'resolved' || !selection.basis || !sourceOwner || !company
          || candidates.some(candidate => candidate.caseGroupId !== groupId || canonicalPartnerName(candidate.partnerName) !== company)
          || members.some(member => canonicalPartnerName(member.partnerName) !== company || member.caseBasisLeadId !== selection.basis!.id)
          || candidates.some(candidate => candidate[sourceKey] && candidate[sourceKey] !== sourceOwner.id)) {
          row.reason = '같은 고객의 접수가 여러 건입니다. 기준 고객 연결을 먼저 확인해주세요.'; continue
        }
        lead = sourceOwner
        customerStatus = selection.basis.status
        targets = candidates
      }
      row.partnerName = lead.partnerName; row.leadId = lead.id
      if (!options.canManageAll && targets.some(target => target.managerEmployeeNo !== options.actorEmployeeNo)) { row.disposition = 'out-of-scope'; row.reason = '담당 고객만 업데이트할 수 있습니다.'; continue }
      if (targets.some(target => !isPartnerAppointmentType(target.appointmentType))) { row.reason = '제휴 접수방법을 먼저 확인해주세요.'; continue }
      const matchingLeads = targets.length > 1 ? leads.filter(candidate => !targets.some(target => target.id === candidate.id) || candidate.id === lead.id) : leads
      const entry = input.kind === 'lumpSum' ? (targets.length > 1 ? buildSalesMatchPlan(source.cash!, [...matchingLeads]) : cashPlan)?.entries.find(candidate => candidate.identityKey === identity) : (targets.length > 1 ? buildSubscriptionMatchPlan(source.subscription!, [...matchingLeads]) : subPlan)?.entries.find(candidate => candidate.identityKey === identity)
      if (source.blocked.has(identity) || entry && ['review', 'ambiguous'].includes(entry.disposition)) { row.reason = '주문 상태·금액 또는 원주문 연결 확인이 필요합니다.'; continue }
      const kindSourceId = input.kind === 'lumpSum' ? lead.lumpSumSourceId : lead.subscriptionSourceId
      const oldPeriods = input.kind === 'lumpSum' ? lead.salesRawPeriods : lead.subscriptionRawPeriods
      const oldPeriod = oldPeriods?.[input.period] as SourcePeriod | undefined
      const count = source.sourceCounts.get(identity) ?? 0
      if (!count) { row.reason = '반영 가능한 원본 주문이 없습니다.'; continue }
      const next = input.kind === 'lumpSum' ? cashPeriod(source.cash?.customers.find(customer => customer.identityKey === identity)?.orders ?? [], source.cashLines.filter(line => line.identity === identity), input, options, count) : subscriptionPeriod(source.subscription?.customers.find(customer => customer.identityKey === identity)?.items ?? [], input, options, count)
      if (Object.values(next).some(value => value === undefined || typeof value === 'number' && !Number.isSafeInteger(value))) { row.reason = '원본 정산 기준금액을 확인해주세요.'; continue }
      const previousCount = oldPeriod?.sourceRowCount ?? (oldPeriod ? 'orderCount' in oldPeriod ? oldPeriod.orderCount + (oldPeriod.cancelledOrderCount ?? 0) : oldPeriod.itemCount + (oldPeriod.cancelledItemCount ?? 0) : 0)
      if (count < previousCount || targets.some(target => { const old = (input.kind === 'lumpSum' ? target.salesRawPeriods : target.subscriptionRawPeriods)?.[input.period] as SourcePeriod | undefined; return old && count < (old.sourceRowCount ?? ('orderCount' in old ? old.orderCount + (old.cancelledOrderCount ?? 0) : old.itemCount + (old.cancelledItemCount ?? 0))) })) { row.reason = '기존보다 주문 행이 적습니다. 해당 월 전체 자료를 다시 복사해주세요.'; continue }
      const comparable = (period: SourcePeriod) => ({ ...period, sourceHash: '', importedAt: '', sourceRowCount: undefined, ...('orderCount' in period ? { tentativeOrderCount: period.tentativeOrderCount ?? 0, tentativeAmount: period.tentativeAmount ?? 0, eligibleTentativeAmount: period.eligibleTentativeAmount ?? 0, cancelledOrderCount: period.cancelledOrderCount ?? 0, cancelledAmount: period.cancelledAmount ?? (period.cancelledOrderCount ? undefined : 0) } : { cancelledItemCount: period.cancelledItemCount ?? 0, cancelledBasisAmount: period.cancelledBasisAmount ?? (period.cancelledItemCount ? undefined : 0) }) })
      row.previousAmount = sourceAmount(oldPeriod); row.newAmount = sourceAmount(next)
      if (options.validatedScope === 'detected-month' && row.previousAmount !== undefined && row.newAmount !== undefined && row.newAmount < row.previousAmount) {
        const canceled = (period?: SourcePeriod) => !period ? 0 : 'confirmedAmount' in period ? period.cancelledAmount : period.cancelledBasisAmount
        const previousCanceled = canceled(oldPeriod), nextCanceled = canceled(next)
        const explainedByCancel = typeof previousCanceled === 'number' && typeof nextCanceled === 'number' && nextCanceled - previousCanceled >= row.previousAmount - row.newAmount
        const message = explainedByCancel ? '취소된 주문을 제외해 전산금액이 줄어듭니다. 반영 전 금액을 확인해주세요.' : '기존보다 전산금액이 적습니다. 해당 월 전체 자료와 금액을 확인해주세요.'
        result.issues.push({ severity: 'warning', blocking: false, code: explainedByCancel ? 'cancelled-amount-reduction' : 'unexplained-amount-reduction', message })
        if (!explainedByCancel) { row.reason = message; continue }
      }
      if (targets.every(target => { const old = (input.kind === 'lumpSum' ? target.salesRawPeriods : target.subscriptionRawPeriods)?.[input.period] as SourcePeriod | undefined; return old && same(comparable(old), comparable(next)) })) { row.disposition = 'unchanged'; row.reason = '이미 같은 자료가 반영되어 있습니다.'; continue }
      // A new or changed active order on a canceled selected customer needs
      // confirmation; an identical import and source-proven cancellation remain valid.
      if (customerStatus === '취소' && (sourceAmount(next) ?? 0) > 0) { row.reason = '취소된 고객의 활성 주문 연결을 먼저 확인해주세요.'; continue }
      if (kindSourceId && kindSourceId !== lead.id) { row.reason = '묶음 고객의 기준·주문 연결을 먼저 확인해주세요.'; continue }
      if (lead.subscriptionSettlementReview || leads.some(candidate => candidate.subscriptionSettlementReview?.linkedSource?.leadId === lead.id || candidate.subscriptionSettlementReview?.cashOnly?.linkedSource?.leadId === lead.id)) { row.reason = '수기 검수된 정산 연결에 변경이 있어 확인이 필요합니다.'; continue }
      const candidatePatches: RawPastePatch[] = []
      let unsafeAmount = false
      for (const target of targets) {
        const periods = input.kind === 'lumpSum' ? { ...target.salesRawPeriods, [input.period]: next as SalesRawPeriod } : { ...target.subscriptionRawPeriods, [input.period]: next as SubscriptionRawPeriod }
        const amounts = derivedAmountFields(target, input.kind, periods)
        if (!amounts) { unsafeAmount = true; break }
        candidatePatches.push({ leadId: target.id, fields: input.kind === 'lumpSum' ? { salesRawPeriods: periods as Record<string, SalesRawPeriod>, ...amounts, updatedAt: options.now } : { subscriptionRawPeriods: periods as Record<string, SubscriptionRawPeriod>, ...amounts, updatedAt: options.now } })
      }
      if (unsafeAmount) { row.reason = '기존 수기 구매금액의 구분을 먼저 확인해주세요.'; continue }
      if (lead.caseGroupId) {
        const members = leads.filter(member => member.caseGroupId === lead.caseGroupId)
        const before = caseBasisFor(members)
        const after = caseBasisFor(members.map(member => ({ ...member, ...candidatePatches.find(patch => patch.leadId === member.id)?.fields })))
        if (after.status !== 'resolved' || after.basis?.id !== before.basis?.id || !same(after.mergeMemberIds, before.mergeMemberIds)) { row.reason = '묶음 고객의 수기금액과 기준이 달라져 반영을 보류합니다.'; continue }
      }
      row.disposition = 'update'
      result.patches.push(...candidatePatches)
    }
    if (options.validatedScope === 'detected-month') {
      const reviewed = new Set(identityKeys)
      let missingCustomers = 0
      for (const lead of leads) {
        if (!options.canManageAll && lead.managerEmployeeNo !== options.actorEmployeeNo) continue
        const identity = customerIdentityKey(lead.customerName, lead.phoneLast4)
        const previous = (input.kind === 'lumpSum' ? lead.salesRawPeriods : lead.subscriptionRawPeriods)?.[input.period] as SourcePeriod | undefined
        const count = previous?.sourceRowCount ?? (previous ? 'orderCount' in previous ? previous.orderCount + (previous.cancelledOrderCount ?? 0) : previous.itemCount + (previous.cancelledItemCount ?? 0) : 0)
        if (!identity || reviewed.has(identity) || !previous || !count) continue
        reviewed.add(identity); missingCustomers++
        result.rows.push({ customerName: lead.customerName, phoneLast4: lead.phoneLast4, partnerName: lead.partnerName, leadId: lead.id,
          disposition: 'held', previousAmount: sourceAmount(previous), reason: '이번 자료에 기존 주문이 없습니다. 기존 전산금액을 유지합니다.' })
      }
      if (missingCustomers) result.issues.push({ severity: 'warning', blocking: false, code: 'missing-existing-customers', message: '기존 주문 고객 ' + missingCustomers + '명이 이번 자료에 없어 기존 전산금액을 유지합니다.' })
    }
  }
  result.summary.customers = result.rows.length
  result.summary.updated = result.rows.filter(row => row.disposition === 'update').length
  result.summary.unchanged = result.rows.filter(row => row.disposition === 'unchanged').length
  result.summary.held = result.rows.filter(row => row.disposition === 'held').length
  result.summary.unmatched = result.rows.filter(row => row.disposition === 'unmatched').length
  result.summary.outOfScope = result.rows.filter(row => row.disposition === 'out-of-scope').length
  result.summary.errorCount = result.issues.filter(issue => issue.severity === 'error').length
  result.summary.warningCount = result.issues.filter(issue => issue.severity === 'warning').length
  result.summary.ready = result.summary.errorCount === 0 && result.patches.length > 0
  if (!result.summary.ready) result.patches = []
  return result
}
