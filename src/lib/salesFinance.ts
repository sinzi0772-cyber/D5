import type { Lead } from '../types'
import { isSubscriptionRebatePartner } from './subscriptionPartners'
import { financialCaseLeadsFor } from './caseBasis'
import { canonicalPartnerName } from './partners'
import { isPartnerAppointmentType } from './partnerAppointments'

export { isSubscriptionRebatePartner } from './subscriptionPartners'

type FinancialLead = Pick<Lead, 'id' | 'status' | 'purchaseType' | 'purchaseAmount' | 'lumpSumAmount' | 'subscriptionAmount' | 'lumpSumSourceId' | 'subscriptionSourceId' | 'caseBasisLeadId' | 'partnerName' | 'appointmentType' | 'salesRawPeriods' | 'subscriptionRawPeriods' | 'subscriptionSettlementReview'>
type PurchaseKind = 'lumpSum' | 'subscription'
export type PurchaseOrderStage = '확정' | '예약' | '가예약' | '출하대기' | '취소'
export interface PurchaseOrderStageGroup { kind: PurchaseKind; stages: readonly PurchaseOrderStage[] }
export interface SalesRawAmounts {
  current: boolean
  confirmed: number
  reserved: number
  tentative: number
  completed: number
  pending: number
  eligibleConfirmed: number
  eligibleReserved: number
  eligibleTentative: number
}
export interface SubscriptionRawAmounts {
  current: boolean
  confirmed: number
  pending: number
  eligibleConfirmed: number
  eligiblePending: number
}
/** Nonserializable calculation context. Never a saved Lead field or fabricated RAW. */
export interface CaseFinancialProjection {
  activeLumpSumAmount?: number
  activeSubscriptionAmount?: number
  orderStages?: readonly PurchaseOrderStage[]
  orderStageGroups?: readonly PurchaseOrderStageGroup[]
  lumpSumBasis: number
  subscriptionBasis: number
  salesRaw: SalesRawAmounts
  subscriptionRaw: SubscriptionRawAmounts
  pendingAmount: number
  confirmedSales: number
  completedSales: number
  lumpSumSource: PurchaseAmountSource
  subscriptionSource: PurchaseAmountSource
  manualCommissionKinds: ReadonlySet<PurchaseKind>
  commissionVerificationRequired: boolean
}
const caseFinancialProjections = new WeakMap<object, CaseFinancialProjection>()
const borrowedPurchaseKinds = new WeakMap<FinancialLead, ReadonlySet<PurchaseKind>>()

export function registerBorrowedPurchaseKinds(lead: Lead, kinds: readonly PurchaseKind[]): void {
  borrowedPurchaseKinds.set(lead, new Set(kinds))
}
const linkedSettlementBases = new WeakMap<FinancialLead, { subscription?: number; lumpSum?: number }>()

export function registerLinkedSettlementBasis(lead: Lead, basis: { subscription?: number; lumpSum?: number }): void {
  linkedSettlementBases.set(lead, basis)
}
export function registerCaseFinancialProjection(lead: Lead, totals: CaseFinancialProjection): Lead {
  caseFinancialProjections.set(lead, totals)
  return lead
}
const validAmount = (value?: number) => typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : 0
export const lumpSumAmountFor = (lead: Pick<Lead, 'purchaseType' | 'purchaseAmount' | 'lumpSumAmount'>) => validAmount(lead.lumpSumAmount ?? (lead.purchaseType === '일시불' ? lead.purchaseAmount : undefined))
export const subscriptionAmountFor = (lead: Pick<Lead, 'purchaseType' | 'purchaseAmount' | 'subscriptionAmount'>) => validAmount(lead.subscriptionAmount ?? (lead.purchaseType === '구독' ? lead.purchaseAmount : undefined))
export const totalPurchaseAmountFor = (lead: FinancialLead) => lumpSumAmountFor(lead) + subscriptionAmountFor(lead)

/** An explicit alias displays shared amounts but never creates another purchase. */
export function isFinancialOwnerFor(lead: Pick<Lead, 'id' | 'lumpSumSourceId' | 'subscriptionSourceId' | 'caseBasisLeadId'>, kind: 'lumpSum' | 'subscription'): boolean {
  if (lead.caseBasisLeadId && lead.caseBasisLeadId !== lead.id) return false
  const sourceId = kind === 'lumpSum' ? lead.lumpSumSourceId : lead.subscriptionSourceId
  return sourceId === undefined || sourceId === lead.id
}

const positiveCount = (count: unknown): boolean => typeof count === 'number' && Number.isSafeInteger(count) && count > 0
const positiveAmount = (amount: unknown): boolean => typeof amount === 'number' && Number.isFinite(amount) && amount > 1
const originalPeriod = (period: { sourceHash: string; period: string }): boolean =>
  typeof period.sourceHash === 'string' && Boolean(period.sourceHash.trim()) && /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(period.period)

/** Cancellation evidence is independent of the preserved manually entered amount. */
export function hasCancelledOrderEvidenceFor(lead: FinancialLead, kind: PurchaseKind): boolean {
  return kind === 'lumpSum'
    ? Object.values(lead.salesRawPeriods || {}).some(period => originalPeriod(period) && positiveCount(period.cancelledOrderCount))
    : Object.values(lead.subscriptionRawPeriods || {}).some(period => originalPeriod(period) && positiveCount(period.cancelledItemCount))
}

export function hasOnlyCancelledOrdersFor(lead: FinancialLead, kind: PurchaseKind): boolean {
  if (!hasCancelledOrderEvidenceFor(lead, kind)) return false
  return kind === 'lumpSum'
    ? Object.values(lead.salesRawPeriods || {}).every(period => !positiveCount(period.confirmedOrderCount) && !positiveCount(period.reservedOrderCount) && !positiveCount(period.tentativeOrderCount)
      && period.confirmedAmount === 0 && period.reservedAmount === 0 && (period.tentativeAmount || 0) === 0)
    : Object.values(lead.subscriptionRawPeriods || {}).every(period => !positiveCount(period.confirmedItemCount) && !positiveCount(period.pendingItemCount)
      && period.confirmedBasisAmount === 0 && period.pendingBasisAmount === 0)
}

/** Original order stages never come from a customer outcome or a manual amount. */
export function purchaseOrderStagesFor(lead: FinancialLead, kind?: PurchaseKind): PurchaseOrderStage[] {
  const projection = caseFinancialProjections.get(lead)
  if (projection?.orderStageGroups) {
    const stages = new Set(projection.orderStageGroups.filter(group => !kind || group.kind === kind).flatMap(group => group.stages))
    return (['확정', '예약', '가예약', '출하대기', '취소'] as const).filter(stage => stages.has(stage))
  }
  if (!kind && projection?.orderStages) return [...projection.orderStages]
  const stages = new Set<PurchaseOrderStage>()
  if ((!kind || kind === 'lumpSum') && isFinancialOwnerFor(lead, 'lumpSum')) for (const period of Object.values(lead.salesRawPeriods || {})) {
    if (!originalPeriod(period)) continue
    if (positiveCount(period.confirmedOrderCount) && positiveAmount(period.confirmedAmount)) stages.add('확정')
    if (positiveCount(period.reservedOrderCount) && positiveAmount(period.reservedAmount)) stages.add('예약')
    if (positiveCount(period.tentativeOrderCount) && positiveAmount(period.tentativeAmount)) stages.add('가예약')
    if (positiveCount(period.cancelledOrderCount)) stages.add('취소')
  }
  if ((!kind || kind === 'subscription') && isFinancialOwnerFor(lead, 'subscription')) for (const period of Object.values(lead.subscriptionRawPeriods || {})) {
    if (!originalPeriod(period)) continue
    if (positiveCount(period.confirmedItemCount) && positiveAmount(period.confirmedBasisAmount)) stages.add('확정')
    if (positiveCount(period.pendingItemCount) && positiveAmount(period.pendingBasisAmount)) {
      if (period.includedStatuses.includes('출하대기')) stages.add('출하대기')
      else if (period.includedStatuses.includes('예약')) stages.add('예약')
    }
    if (positiveCount(period.cancelledItemCount)) stages.add('취소')
  }
  return (['확정', '예약', '가예약', '출하대기', '취소'] as const).filter(stage => stages.has(stage))
}

export function purchaseOrderStageGroupsFor(lead: FinancialLead): PurchaseOrderStageGroup[] {
  return (['lumpSum', 'subscription'] as const).flatMap(kind => {
    const stages = purchaseOrderStagesFor(lead, kind)
    return stages.length ? [{ kind, stages }] : []
  })
}

function activePurchaseAmountFor(lead: FinancialLead, kind: PurchaseKind): number {
  const amount = kind === 'lumpSum' ? lumpSumAmountFor(lead) : subscriptionAmountFor(lead)
  if (!hasCancelledOrderEvidenceFor(lead, kind)) return amount
  const raw = kind === 'lumpSum' ? salesRawAmountsFor(lead) : subscriptionRawAmountsFor(lead)
  const admitted = kind === 'lumpSum'
    ? (raw as SalesRawAmounts).confirmed + (raw as SalesRawAmounts).reserved + (raw as SalesRawAmounts).tentative
    : (raw as SubscriptionRawAmounts).confirmed + (raw as SubscriptionRawAmounts).pending
  return Math.min(amount, Math.max(0, admitted))
}

export const financialLumpSumAmountFor = (lead: FinancialLead) => isFinancialOwnerFor(lead, 'lumpSum')
  ? caseFinancialProjections.get(lead)?.activeLumpSumAmount ?? activePurchaseAmountFor(lead, 'lumpSum') : 0
export const financialSubscriptionAmountFor = (lead: FinancialLead) => isFinancialOwnerFor(lead, 'subscription')
  ? caseFinancialProjections.get(lead)?.activeSubscriptionAmount ?? activePurchaseAmountFor(lead, 'subscription') : 0
export const financialTotalPurchaseAmountFor = (lead: FinancialLead) => financialLumpSumAmountFor(lead) + financialSubscriptionAmountFor(lead)

/** One amount per case; pending choices contribute no amount. Independent
 * originals are added only by the explicit, validated full-roster merge model. */
export function displayedPurchaseAmountFor(leads: readonly Lead[]): number {
  return financialCaseLeadsFor(leads).reduce((sum, lead) => sum + financialTotalPurchaseAmountFor(lead), 0)
}

export function salesRawAmountsFor(lead: FinancialLead): SalesRawAmounts {
  const projection = caseFinancialProjections.get(lead)
  if (projection) return { ...projection.salesRaw }
  const periods = Object.values(lead.salesRawPeriods || {})
  const sum = (key: 'confirmedAmount' | 'reservedAmount' | 'tentativeAmount' | 'eligibleConfirmedAmount' | 'eligibleReservedAmount' | 'eligibleTentativeAmount') => periods.reduce((total, period) => total + (typeof period[key] === 'number' && Number.isFinite(period[key]) ? period[key] : 0), 0)
  // Preserve signed subtotals: a confirmed refund may offset a reserved order.
  const confirmed = sum('confirmedAmount')
  const reserved = sum('reservedAmount')
  const tentative = sum('tentativeAmount')
  const completedReservations = periods.reduce((total, period) => total + (period.completedStatuses?.includes('예약') ? period.reservedAmount || 0 : 0) + (period.completedStatuses?.includes('가예약') ? period.tentativeAmount || 0 : 0), 0)
  // A manual amount change must not retain an unrelated RAW commission basis.
  const current = periods.length > 0 && lumpSumAmountFor(lead) === Math.max(0, confirmed + reserved + tentative)
  return {
    current,
    confirmed,
    reserved,
    tentative,
    completed: confirmed + completedReservations,
    pending: reserved + tentative - completedReservations,
    eligibleConfirmed: current ? sum('eligibleConfirmedAmount') : 0,
    eligibleReserved: current ? sum('eligibleReservedAmount') : 0,
    eligibleTentative: current ? sum('eligibleTentativeAmount') : 0,
  }
}

/** Expected fees combine payable RAW and eligible manual purchase estimates. */
export function expectedRebateFor(lead: FinancialLead): number {
  return expectedRebateBreakdownFor(lead).total
}

export function subscriptionRawAmountsFor(lead: FinancialLead): SubscriptionRawAmounts {
  const projection = caseFinancialProjections.get(lead)
  if (projection) return { ...projection.subscriptionRaw }
  const periods = Object.values(lead.subscriptionRawPeriods || {})
  const sum = (key: 'confirmedBasisAmount' | 'pendingBasisAmount' | 'eligibleConfirmedBasisAmount' | 'eligiblePendingBasisAmount') => periods.reduce((total, period) => total + (Number.isFinite(period[key]) ? period[key] : 0), 0)
  const confirmed = sum('confirmedBasisAmount')
  const pending = sum('pendingBasisAmount')
  const current = periods.length > 0 && subscriptionAmountFor(lead) === Math.max(0, confirmed + pending)
  return { current, confirmed, pending, eligibleConfirmed: current ? sum('eligibleConfirmedBasisAmount') : 0, eligiblePending: current ? sum('eligiblePendingBasisAmount') : 0 }
}

/** Only the original owner's current RAW evidence contributes pending money. */
export function financialPendingAmountFor(lead: FinancialLead): number {
  const projection = caseFinancialProjections.get(lead)
  if (projection) return projection.pendingAmount
  const raw = salesRawAmountsFor(lead)
  const subscription = subscriptionRawAmountsFor(lead)
  return (isFinancialOwnerFor(lead, 'lumpSum') && raw.current ? raw.pending : 0)
    + (isFinancialOwnerFor(lead, 'subscription') && subscription.current ? subscription.pending : 0)
}

export interface PurchaseAmountSource {
  kind: 'raw' | 'manual' | 'empty'
  amount: number
  rawAmount: number | null
}

/** Report amount provenance without replacing a manually entered amount. */
export function purchaseAmountSourceFor(lead: FinancialLead, kind: 'lumpSum' | 'subscription'): PurchaseAmountSource {
  const projection = caseFinancialProjections.get(lead)
  if (projection) return { ...(kind === 'lumpSum' ? projection.lumpSumSource : projection.subscriptionSource) }
  const amount = kind === 'lumpSum' ? lumpSumAmountFor(lead) : subscriptionAmountFor(lead)
  const enteredAmount = kind === 'lumpSum'
    ? lead.lumpSumAmount ?? (lead.purchaseType === '일시불' ? lead.purchaseAmount : undefined)
    : lead.subscriptionAmount ?? (lead.purchaseType === '구독' ? lead.purchaseAmount : undefined)
  const hasEnteredAmount = typeof enteredAmount === 'number' && Number.isFinite(enteredAmount) && enteredAmount >= 0
  const hasRaw = Object.keys((kind === 'lumpSum' ? lead.salesRawPeriods : lead.subscriptionRawPeriods) || {}).length > 0
  let current: boolean
  let rawAmount: number | null
  if (kind === 'lumpSum') {
    const raw = salesRawAmountsFor(lead)
    current = raw.current
    rawAmount = hasRaw ? Math.max(0, raw.confirmed + raw.reserved + raw.tentative) : null
  } else {
    const raw = subscriptionRawAmountsFor(lead)
    current = raw.current
    rawAmount = hasRaw ? Math.max(0, raw.confirmed + raw.pending) : null
  }
  return { kind: current ? 'raw' : hasEnteredAmount ? 'manual' : 'empty', amount, rawAmount }
}

/** Verify the entered total and the original status breakdown before estimating commission. */
export function commissionVerificationRequiredFor(lead: FinancialLead): boolean {
  const projection = caseFinancialProjections.get(lead)
  if (projection) return projection.commissionVerificationRequired
  const linked = linkedSettlementBases.get(lead)
  return isFinancialOwnerFor(lead, 'lumpSum') && !hasOnlyCancelledOrdersFor(lead, 'lumpSum') && lumpSumAmountFor(lead) > 0 && linked?.lumpSum === undefined
    && (!salesRawAmountsFor(lead).current || Object.values(lead.salesRawPeriods || {}).some(period => period.confirmedOrderCount > 0 && !Number.isSafeInteger(period.settlementBasisAmount)))
    || isFinancialOwnerFor(lead, 'subscription') && !hasOnlyCancelledOrdersFor(lead, 'subscription') && isSubscriptionRebatePartner(lead.partnerName) && subscriptionAmountFor(lead) > 0
    && linked?.subscription !== subscriptionAmountFor(lead)
    && (!subscriptionRawAmountsFor(lead).current || Object.values(lead.subscriptionRawPeriods || {}).some(period => period.confirmedItemCount > 0 && !validSubscriptionSettlementBasis(period.settlementBasisAmount)))
}

const validSubscriptionSettlementBasis = (amount: number | undefined): amount is number => typeof amount === 'number' && Number.isSafeInteger(amount) && amount >= 0

/** A review applies only to its exact entered amount and unchanged original evidence. */
export function reviewedSubscriptionSettlementBasisFor(lead: FinancialLead, sourcePeriods = lead.subscriptionRawPeriods): number {
  const review = lead.subscriptionSettlementReview
  if (!review || typeof review.period !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(review.period)
    || typeof review.sourceHash !== 'string' || !review.sourceHash || typeof review.reviewedAt !== 'string' || !Number.isFinite(Date.parse(review.reviewedAt))
    || review.partnerName !== canonicalPartnerName(lead.partnerName)
    || typeof review.enteredAmount !== 'number' || review.enteredAmount <= 0 || review.enteredAmount !== subscriptionAmountFor(lead)) return 0
  const period = sourcePeriods?.[review.period]
  if (!period || period.period !== review.period || period.sourceHash !== review.sourceHash
    || period.confirmedBasisAmount !== review.confirmedBasisAmount || period.pendingBasisAmount !== review.pendingBasisAmount
    || !validSubscriptionSettlementBasis(period.settlementBasisAmount) || period.settlementBasisAmount !== review.settlementBasisAmount
    || !validSubscriptionSettlementBasis(review.confirmedBasisAmount) || !validSubscriptionSettlementBasis(review.pendingBasisAmount)
    || review.settlementBasisAmount > review.confirmedBasisAmount) return 0
  return period.settlementBasisAmount
}

function manualBasisFor(lead: FinancialLead, kind: PurchaseKind, amount: number, restrictedRawBasis?: number): { amount: number; manual: boolean } {
  if (lead.status !== '구매완료' || !isPartnerAppointmentType(lead.appointmentType) || !canonicalPartnerName(lead.partnerName)
    || borrowedPurchaseKinds.get(lead)?.has(kind) || !Number.isSafeInteger(amount) || amount <= 1) return { amount: 0, manual: false }
  // A mismatched total cannot turn known pending or non-payable orders into a sale.
  const basis = restrictedRawBasis === undefined ? amount : Math.min(amount, Math.max(0, restrictedRawBasis))
  return { amount: basis, manual: basis > 0 && (restrictedRawBasis === undefined || basis < restrictedRawBasis) }
}

function commissionBasisFor(lead: FinancialLead, kind: PurchaseKind): { amount: number; manual: boolean } {
  if (!isFinancialOwnerFor(lead, kind) || (kind === 'subscription' && !isSubscriptionRebatePartner(lead.partnerName))) return { amount: 0, manual: false }
  const linked = linkedSettlementBases.get(lead)
  const hasCancelled = hasCancelledOrderEvidenceFor(lead, kind)

  if (kind === 'lumpSum') {
    const periods = Object.values(lead.salesRawPeriods || {})
    const raw = salesRawAmountsFor(lead)
    const payable = periods.reduce((total, { settlementBasisAmount }) =>
      total + (typeof settlementBasisAmount === 'number' && Number.isSafeInteger(settlementBasisAmount) ? settlementBasisAmount : 0), 0)
    if (raw.current) return { amount: payable, manual: false }
    if (linked?.lumpSum !== undefined) return { amount: hasCancelled ? Math.min(linked.lumpSum, payable) : linked.lumpSum, manual: false }
    if (lead.subscriptionSettlementReview?.cashOnly || lead.subscriptionSettlementReview?.linkedSource?.cashRoute) return { amount: 0, manual: false }
    const restricted = periods.length > 0 && (hasCancelled || payable <= 0 || payable !== raw.confirmed + raw.reserved + raw.tentative
      || raw.reserved !== 0 || raw.tentative !== 0 || periods.some(period => period.returnAmount !== 0))
    return manualBasisFor(lead, kind, lumpSumAmountFor(lead), restricted ? payable : undefined)
  }

  const periods = Object.values(lead.subscriptionRawPeriods || {})
  const raw = subscriptionRawAmountsFor(lead)
  const payable = periods.reduce((total, { settlementBasisAmount }) =>
    total + (validSubscriptionSettlementBasis(settlementBasisAmount) ? settlementBasisAmount : 0), 0)
  if (raw.current) return { amount: payable, manual: false }
  if (linked?.subscription !== undefined) return { amount: hasCancelled ? Math.min(linked.subscription, payable) : linked.subscription, manual: false }
  const reviewed = lead.subscriptionSettlementReview?.linkedSource ? 0 : reviewedSubscriptionSettlementBasisFor(lead)
  if (reviewed > 0) return { amount: reviewed, manual: false }
  // A previously reviewed mismatch needs a new check when the input or review changes.
  if (lead.subscriptionSettlementReview?.period !== undefined) return { amount: 0, manual: false }
  const restricted = periods.length > 0 && (hasCancelled || payable <= 0 || payable !== raw.confirmed + raw.pending || raw.pending !== 0)
  return manualBasisFor(lead, kind, subscriptionAmountFor(lead), restricted ? payable : undefined)
}

/** Preserve signed cash RAW subtotals until the logical case is totaled. */
export function signedCommissionBasisFor(lead: FinancialLead, kind: PurchaseKind): number {
  const projection = caseFinancialProjections.get(lead)
  if (projection) return kind === 'lumpSum' ? projection.lumpSumBasis : projection.subscriptionBasis
  return commissionBasisFor(lead, kind).amount
}

export function manualCommissionBasisUsedFor(lead: FinancialLead, kind: PurchaseKind): boolean {
  const projection = caseFinancialProjections.get(lead)
  return projection ? projection.manualCommissionKinds.has(kind) : commissionBasisFor(lead, kind).manual
}

export interface ExpectedRebateBreakdown {
  lumpSumBasis: number
  subscriptionBasis: number
  lumpSumCommission: number
  subscriptionCommission: number
  total: number
}

export const EXPECTED_COMMISSION_PERCENT = { lumpSum: 2, subscription: 1.5 } as const

/** Round each purchase method to whole won before adding customer and case totals. */
export function expectedRebateBreakdownFor(lead: FinancialLead): ExpectedRebateBreakdown {
  const lumpSumBasis = Math.max(0, signedCommissionBasisFor(lead, 'lumpSum'))
  const subscriptionBasis = signedCommissionBasisFor(lead, 'subscription')
  const lumpSumCommission = Math.round(lumpSumBasis * EXPECTED_COMMISSION_PERCENT.lumpSum / 100)
  const subscriptionCommission = Math.round(subscriptionBasis * EXPECTED_COMMISSION_PERCENT.subscription / 100)
  return {
    lumpSumBasis,
    subscriptionBasis,
    lumpSumCommission,
    subscriptionCommission,
    total: lumpSumCommission + subscriptionCommission,
  }
}

export const expectedSubscriptionRebateFor = (lead: FinancialLead) => expectedRebateBreakdownFor(lead).subscriptionCommission
export const expectedLumpSumRebateFor = (lead: FinancialLead) => expectedRebateBreakdownFor(lead).lumpSumCommission

function manualSaleAmountFor(lead: FinancialLead, kind: PurchaseKind, entered: number, raw: number): number {
  return hasCancelledOrderEvidenceFor(lead, kind) ? Math.min(entered, raw) : entered
}

export function confirmedSalesFor(lead: Lead): number {
  const projection = caseFinancialProjections.get(lead)
  if (projection) return projection.confirmedSales
  const raw = salesRawAmountsFor(lead)
  const subscription = subscriptionRawAmountsFor(lead)
  return (isFinancialOwnerFor(lead, 'lumpSum') ? raw.current ? raw.confirmed : lead.status === '구매완료' ? manualSaleAmountFor(lead, 'lumpSum', lumpSumAmountFor(lead), raw.confirmed) : 0 : 0)
    + (isFinancialOwnerFor(lead, 'subscription') ? subscription.current ? subscription.confirmed : lead.status === '구매완료' ? manualSaleAmountFor(lead, 'subscription', subscriptionAmountFor(lead), subscription.confirmed) : 0 : 0)
}

/** Business completion is separate from original order confirmation or delivery. */
export function completedSalesFor(lead: Lead): number {
  const projection = caseFinancialProjections.get(lead)
  if (projection) return projection.completedSales
  const raw = salesRawAmountsFor(lead)
  const subscription = subscriptionRawAmountsFor(lead)
  return (isFinancialOwnerFor(lead, 'lumpSum') ? raw.current ? raw.completed : lead.status === '구매완료' ? manualSaleAmountFor(lead, 'lumpSum', lumpSumAmountFor(lead), raw.completed) : 0 : 0)
    + (isFinancialOwnerFor(lead, 'subscription') ? subscription.current ? subscription.confirmed : lead.status === '구매완료' ? manualSaleAmountFor(lead, 'subscription', subscriptionAmountFor(lead), subscription.confirmed) : 0 : 0)
}
