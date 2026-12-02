import type { Lead, SalesRawPeriod, SubscriptionRawPeriod } from '../types'
import { financialCaseLeadFor, verifiedLinkedOrderRoutesFor, type CaseBasisSelection } from './caseBasis'

export type DeliveryProgress = '배송완료' | '일부 배송완료' | '배송 확인 중'
type Kind = 'lumpSum' | 'subscription'
type Period = SalesRawPeriod | SubscriptionRawPeriod
type Evidence = { active: number; completed: number; unknown: boolean }
const kinds: readonly Kind[] = ['lumpSum', 'subscription']
const periodsFor = (lead: Lead, kind: Kind): readonly Period[] => Object.values(kind === 'lumpSum' ? lead.salesRawPeriods || {} : lead.subscriptionRawPeriods || {})
const sourceFor = (lead: Lead, kind: Kind) => kind === 'lumpSum' ? lead.lumpSumSourceId : lead.subscriptionSourceId
const count = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
const positive = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value > 1
const validSource = (period: Period) => typeof period.sourceHash === 'string' && Boolean(period.sourceHash.trim()) && /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(period.period)
const isClosed = (lead: Lead) => lead.status === '취소' || lead.status === '상담 마감'

function enteredAmount(lead: Lead, kind: Kind): number | undefined {
  const direct = kind === 'lumpSum' ? lead.lumpSumAmount : lead.subscriptionAmount
  if (typeof direct === 'number' && Number.isFinite(direct) && direct >= 0) return direct
  return lead.purchaseType === (kind === 'lumpSum' ? '일시불' : '구독') ? lead.purchaseAmount : undefined
}

function activePeriod(period: Period): boolean {
  return 'orderCount' in period
    ? period.confirmedOrderCount > 0 || period.reservedOrderCount > 0 || (period.tentativeOrderCount || 0) > 0
      || positive(period.confirmedAmount) || positive(period.reservedAmount) || positive(period.tentativeAmount)
    : period.confirmedItemCount > 0 || period.pendingItemCount > 0
      || positive(period.confirmedBasisAmount) || positive(period.pendingBasisAmount)
}

function canceledPeriod(period: Period): boolean {
  return 'orderCount' in period ? (period.cancelledOrderCount || 0) > 0 : (period.cancelledItemCount || 0) > 0
}

function collect(lead: Lead, kind: Kind, override?: readonly Period[]): Evidence {
  const periods = override || periodsFor(lead, kind)
  const evidence: Evidence = { active: 0, completed: 0, unknown: false }
  let sawActive = false
  for (const period of periods) {
    const validCounts = validSource(period) && count(period.deliveryItemCount) && count(period.deliveryCompletedItemCount)
      && period.deliveryCompletedItemCount <= period.deliveryItemCount
    if (validCounts && period.deliveryItemCount === 0) {
      if (activePeriod(period)) { sawActive = true; evidence.unknown = true }
      continue
    }
    if (!activePeriod(period) && !validCounts) continue
    sawActive = true
    if (!validCounts) { evidence.unknown = true; continue }
    evidence.active += period.deliveryItemCount!
    evidence.completed += period.deliveryCompletedItemCount!
  }
  // A manually entered second method or legacy period must never be promoted
  // to fully delivered merely because another method has delivery proof.
  const canceledOnly = periods.length > 0 && !sawActive && periods.some(canceledPeriod)
  if (!sawActive && !canceledOnly && positive(enteredAmount(lead, kind))) evidence.unknown = true
  if (!sawActive && !canceledOnly && lead.purchaseType === '일시불+구독'
    && enteredAmount(lead, kind) === undefined && positive(lead.purchaseAmount)) evidence.unknown = true
  return evidence
}

function labelFor(evidence: Evidence): DeliveryProgress | undefined {
  if (evidence.completed <= 0) return evidence.active > 0 && !evidence.unknown ? '배송 확인 중' : undefined
  return !evidence.unknown && evidence.completed === evidence.active ? '배송완료' : '일부 배송완료'
}

function add(total: Evidence, next: Evidence): void {
  total.active += next.active
  total.completed += next.completed
  total.unknown ||= next.unknown
}

/** Only observed source delivery counts supply a label, never dates or policy lists. */
export function deliveryProgressFor(lead: Lead): DeliveryProgress | undefined {
  if (isClosed(lead) || lead.caseBasisLeadId && lead.caseBasisLeadId !== lead.id) return undefined
  const total: Evidence = { active: 0, completed: 0, unknown: false }
  for (const kind of kinds) {
    if (sourceFor(lead, kind) && sourceFor(lead, kind) !== lead.id) {
      if (positive(enteredAmount(lead, kind)) || periodsFor(lead, kind).some(activePeriod)) total.unknown = true
      continue
    }
    add(total, collect(lead, kind))
  }
  return labelFor(total)
}

/** Resolve the same approved whole-customer basis as the financial display. */
export function deliveryProgressForCase(selection: CaseBasisSelection, members: readonly Lead[]): DeliveryProgress | undefined {
  if (selection.status !== 'resolved' || !selection.basis || isClosed(selection.basis)) return undefined
  const financial = financialCaseLeadFor(selection, members)
  if (!financial) return undefined
  const total: Evidence = { active: 0, completed: 0, unknown: false }
  if (selection.mergeMemberIds) {
    // financialCaseLeadFor has validated the complete roster, company and
    // per-method ownership. Each actual source contributes once per method.
    for (const kind of kinds) {
      const seen = new Set<string>()
      for (const member of members) {
        if (enteredAmount(member, kind) === undefined && !periodsFor(member, kind).length) continue
        const ownerId = sourceFor(member, kind) || member.id
        if (seen.has(ownerId)) continue
        seen.add(ownerId)
        const owner = members.find(candidate => candidate.id === ownerId)
        if (!owner || isClosed(owner)) continue
        add(total, collect(owner, kind))
      }
    }
  } else {
    const linked = verifiedLinkedOrderRoutesFor(selection.basis, members)
    for (const kind of kinds) {
      const own = periodsFor(financial, kind)
      if (own.length) { add(total, collect(financial, kind)); continue }
      const selected = new Map<string, Period>()
      for (const { source, row } of linked) {
        if (row.kind !== kind || !row.period || isClosed(source)) continue
        const period = periodsFor(source, kind).find(candidate => candidate.period === row.period)
        if (period) selected.set(source.id + ':' + period.period, period)
      }
      add(total, collect(financial, kind, selected.size ? [...selected.values()] : undefined))
    }
  }
  return labelFor(total)
}
