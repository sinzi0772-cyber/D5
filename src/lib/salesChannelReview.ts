import type { Lead } from '../types'
import { customerDisplayLabel } from './customerDisplay'
import { canonicalPartnerName } from './partners'
import { getOriginalSalesChannels, type StoredSalesChannel } from './salesChannels'

export interface SalesChannelReviewViewer {
  role: string
  employeeNo?: string
  displayName?: string
}

export interface SalesChannelReviewItem {
  key: string
  /** Groups review rows without combining or changing their source purchases. */
  caseKey: string
  leadId: string
  customerLabel: string
  intakeDate: string
  partnerName: string
  kind: 'lumpSum' | 'subscription'
  status: 'mismatch'
  orderStage?: 'tentative' | 'reservation' | 'tentative-and-reservation'
  period: string
  channel1: string
  channel2: string
  managerLabel: string
}

export interface SalesChannelReviewCard extends Omit<SalesChannelReviewItem, 'kind' | 'period'> {
  kinds: SalesChannelReviewItem['kind'][]
  saleMonths: string[]
}

/** Group identical Excel findings without including staff correction history. */
export function groupSalesChannelReviewItems(items: readonly SalesChannelReviewItem[]): SalesChannelReviewCard[] {
  const cards = new Map<string, SalesChannelReviewCard>()
  for (const item of items) {
    const groupKey = JSON.stringify([item.leadId, item.orderStage, item.period, item.channel1, item.channel2])
    const card = cards.get(groupKey)
    if (!card) cards.set(groupKey, {
      key: groupKey, caseKey: item.caseKey, leadId: item.leadId, customerLabel: item.customerLabel,
      intakeDate: item.intakeDate, partnerName: item.partnerName, status: 'mismatch',
      ...(item.orderStage ? { orderStage: item.orderStage } : {}),
      channel1: item.channel1, channel2: item.channel2, managerLabel: item.managerLabel,
      kinds: [item.kind], saleMonths: [item.period],
    })
    else if (!card.kinds.includes(item.kind)) card.kinds.push(item.kind)
  }
  return [...cards.values()]
}

const administrators = new Set(['admin', 'store_manager', 'assistant_manager'])
const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''
const partnerKey = (value: string) => canonicalPartnerName(value).normalize('NFKC').trim().toLowerCase()
  .replace(/^(?:주식회사|\(주\))\s*/, '').replace(/\s*(?:주식회사|\(주\))$/, '').replace(/\s+/g, '')

/** Explicit caller policy only. The broader financial partner list is never a default. */
export function isApprovedSubscriptionReviewPartner(name: string, approvedList: readonly string[]): boolean {
  const key = partnerKey(name)
  return Boolean(key) && approvedList.some(value => typeof value === 'string' && partnerKey(value) === key)
}

/** A stable UI dismissal key, not an authorization or financial identifier. */
function fingerprint(value: unknown): string {
  let hash = 0xcbf29ce484222325n
  for (const character of JSON.stringify(value)) hash = BigInt.asUintN(64, (hash ^ BigInt(character.codePointAt(0)!)) * 0x100000001b3n)
  return hash.toString(16).padStart(16, '0')
}

function viewerCanReview(lead: Lead, viewer: SalesChannelReviewViewer): boolean {
  if (administrators.has(viewer.role)) return true
  if (viewer.role !== 'manager') return false
  const employeeNo = text(viewer.employeeNo)
  // A name match is not sufficient evidence that two staff accounts are the same person.
  return Boolean(employeeNo) && text(lead.managerEmployeeNo) === employeeNo
}

const positiveCohort = (amount: unknown, count: unknown): boolean =>
  typeof amount === 'number' && Number.isFinite(amount) && amount > 1
  && typeof count === 'number' && Number.isSafeInteger(count) && count > 0

function hasConfirmedCohort(lead: Lead, kind: SalesChannelReviewItem['kind'], period: string): boolean {
  const cash = kind === 'lumpSum' ? lead.salesRawPeriods?.[period] : undefined
  const subscription = kind === 'subscription' ? lead.subscriptionRawPeriods?.[period] : undefined
  return positiveCohort(cash?.confirmedAmount ?? subscription?.confirmedBasisAmount,
    cash?.confirmedOrderCount ?? subscription?.confirmedItemCount)
}

/** A monthly path can identify a pending stage only when it has one stage or
 * all original orders have that same path. Mixed paths keep their Excel labels
 * without claiming that a particular stage supplied the mismatched path. */
function pendingCashReviewFor(lead: Lead, period: string, routes: readonly StoredSalesChannel[]) {
  const cash = lead.salesRawPeriods?.[period]
  if (!cash) return
  const tentativeCount = cash.tentativeOrderCount ?? 0
  const tentativeAmount = cash.tentativeAmount ?? 0
  const hasTentative = positiveCohort(tentativeAmount, tentativeCount)
  const hasReservation = positiveCohort(cash.reservedAmount, cash.reservedOrderCount)
  if (!hasTentative && !hasReservation) return

  const stage = hasTentative && hasReservation ? 'tentative-and-reservation' : hasTentative ? 'tentative' : 'reservation'
  const stageCount = hasTentative ? tentativeCount : cash.reservedOrderCount
  const otherPendingCount = hasTentative ? cash.reservedOrderCount : tentativeCount
  const otherPendingAmount = hasTentative ? cash.reservedAmount : tentativeAmount
  const singleStage = stage !== 'tentative-and-reservation' && cash.orderCount === stageCount
    && cash.confirmedOrderCount === 0 && cash.confirmedAmount === 0
    && otherPendingCount === 0 && otherPendingAmount === 0
  const [first] = routes
  const commonPath = routes.length === 1 && first.orderCount === cash.orderCount
    && first.amount === cash.confirmedAmount + cash.reservedAmount + tentativeAmount
  return { stage, attributable: cash.returnAmount === 0 && (singleStage || commonPath) } as const
}

/** Read-only review of actual stored order routes. A financial basis selection
 * cannot turn an independent original order into a copied purchase. Shared
 * aliases are skipped; their direct source owner supplies the one review row.
 * No staff correction or missing route can create a match/mismatch finding. */
export function getSalesChannelReviewItems(
  leads: readonly Lead[],
  viewer: SalesChannelReviewViewer,
  approvedSubscriptionPartners: readonly string[],
): SalesChannelReviewItem[] {
  if (!administrators.has(viewer.role) && viewer.role !== 'manager') return []
  const byId = new Map<string, Lead>()
  for (const lead of leads) if (!byId.has(lead.id)) byId.set(lead.id, lead)
  const candidates = new Map<string, { item: Omit<SalesChannelReviewItem, 'key'>; facts: unknown[] }>()
  for (const lead of byId.values()) {
    const partner = partnerKey(lead.partnerName)
    const reviewConfirmed = lead.status === '구매완료'
    if ((!reviewConfirmed && lead.status !== '관리중') || !partner || partner === '제휴사' || partner === '제휴업체확인필요'
      || !viewerCanReview(lead, viewer)
      || lead.appointmentType !== '이업종제휴' && lead.appointmentType !== '상담예약(이업종)') continue
    const routes = getOriginalSalesChannels(lead)
    const common = {
      caseKey: text(lead.caseGroupId) ? 'case:' + lead.caseGroupId : 'lead:' + lead.id,
      leadId: lead.id, customerLabel: customerDisplayLabel(lead), intakeDate: lead.registeredAt,
      partnerName: canonicalPartnerName(lead.partnerName), managerLabel: text(lead.manager) || '미배정',
    }
    for (const kind of ['lumpSum', 'subscription'] as const) {
      if (kind === 'subscription' && (!reviewConfirmed || !isApprovedSubscriptionReviewPartner(lead.partnerName, approvedSubscriptionPartners))) continue
      const sourceId = kind === 'lumpSum' ? lead.lumpSumSourceId : lead.subscriptionSourceId
      if (sourceId !== undefined && sourceId !== lead.id) continue
      const periods = kind === 'lumpSum' ? lead.salesRawPeriods : lead.subscriptionRawPeriods
      const routesByPeriod = new Map<string, StoredSalesChannel[]>()
      for (const route of routes) {
        if (route.kind !== kind || !route.period) continue
        const stored = routesByPeriod.get(route.period) ?? []
        stored.push(route)
        routesByPeriod.set(route.period, stored)
      }
      for (const [period, periodRoutes] of routesByPeriod) {
        const pending = kind === 'lumpSum' ? pendingCashReviewFor(lead, period, periodRoutes) : undefined
        if (!pending && !(reviewConfirmed && hasConfirmedCohort(lead, kind, period))) continue
        const orderStage = pending?.attributable ? pending.stage : undefined
        for (const route of periodRoutes) {
          if (route.status !== 'mismatch') continue
          const identity = JSON.stringify([lead.id, kind, period, route.channel1, route.channel2])
          let candidate = candidates.get(identity)
          if (!candidate) {
            candidate = { item: { ...common, kind, status: 'mismatch', period,
              ...(orderStage ? { orderStage } : {}), channel1: route.channel1, channel2: route.channel2 }, facts: [] }
            candidates.set(identity, candidate)
          }
          // Source evidence remains in the dismissal fingerprint, not the popup payload.
          candidate.facts.push([text(periods?.[period]?.sourceHash), route.amount,
            route.orderCount, route.itemCount ?? null, route.amountCurrent])
        }
      }
    }
  }
  return [...candidates.entries()].map(([identity, { item, facts }]) => {
    const owner = byId.get(item.leadId)!
    const sourceFacts = [...new Set(facts.map(value => JSON.stringify(value)))].sort()
    return { ...item, key: 'sales-route-' + fingerprint([identity, item.caseKey, text(owner.managerEmployeeNo), text(owner.manager), sourceFacts]) }
  }).sort((a, b) => a.partnerName.localeCompare(b.partnerName, 'ko') || a.customerLabel.localeCompare(b.customerLabel, 'ko')
    || a.kind.localeCompare(b.kind) || b.period.localeCompare(a.period) || a.channel1.localeCompare(b.channel1, 'ko') || a.channel2.localeCompare(b.channel2, 'ko'))
}