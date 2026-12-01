import { useMemo, useState } from 'react'
import { ArrowUpRight, CalendarDays } from 'lucide-react'
import { buildCommissionSettlementMetrics } from '../lib/commissionSettlement'
import { expectedRebateFor } from '../lib/salesFinance'
import { customerDisplayLabel } from '../lib/customerDisplay'
import { caseBasisGroupsFor } from '../lib/caseBasis'
import { getCaseBasisReviewDetails } from '../lib/caseBasisReview'
import { canonicalPartnerName } from '../lib/partners'
import type { Lead } from '../types'
import './MonthlyCommissionPanel.css'

const won = (amount: number) => `${Math.round(amount).toLocaleString('ko-KR')}원`
const monthLabel = (month: string) => { const [year, number] = month.split('-'); return `${year}년 ${Number(number)}월` }
const monthIndex = (month: string) => { const [year, number] = month.split('-').map(Number); return year * 12 + number - 1 }

function defaultSettlementMonth(months: readonly string[], currentMonth: string) {
  if (months.includes(currentMonth)) return currentMonth
  return months.find(month => monthIndex(month) > monthIndex(currentMonth)) || months.at(-1) || currentMonth
}

export function MonthlyCommissionPanel({ leads, partnerName, today, onSelectLead }: {
  leads: Lead[]
  partnerName?: string
  today: string
  onSelectLead: (lead: Lead) => void
}) {
  const [chosenMonth, setChosenMonth] = useState('')
  const metrics = useMemo(() => buildCommissionSettlementMetrics(leads, partnerName), [leads, partnerName])
  const originalById = useMemo(() => new Map(leads.map(lead => [lead.id, lead])), [leads])
  const basisReviews = useMemo(() => {
    const byMember = new Map(caseBasisGroupsFor(leads).flatMap(group => group.members.map(member => [member.id, group] as const)))
    return metrics.basisRequiredLeads.flatMap(lead => {
      const group = byMember.get(lead.id)
      if (!group) return []
      const members = partnerName === undefined ? group.members : group.members.filter(member => canonicalPartnerName(member.partnerName) === canonicalPartnerName(partnerName))
      const hasSales = group.members.some(member => [member.lumpSumAmount, member.subscriptionAmount, member.purchaseAmount].some(amount => typeof amount === 'number' && amount > 0) || Object.keys(member.salesRawPeriods || {}).length > 0 || Object.keys(member.subscriptionRawPeriods || {}).length > 0)
      return [{ lead, members, hasSales, ...getCaseBasisReviewDetails(group.members, group.selection.reason) }]
    })
  }, [leads, partnerName, metrics.basisRequiredLeads])
  const financialBasisCount = basisReviews.filter(review => review.hasSales).length
  const operationalBasisCount = basisReviews.length - financialBasisCount
  const selectOriginal = (projection: Lead) => { const original = originalById.get(projection.id); if (original) onSelectLead(original) }
  const currentMonth = today.slice(0, 7)
  const month = chosenMonth || defaultSettlementMonth(metrics.months.map(bucket => bucket.month), currentMonth)
  const months = [...new Set([currentMonth, month, ...metrics.months.map(bucket => bucket.month)])].sort((a, b) => monthIndex(a) - monthIndex(b))
  const selected = metrics.months.find(bucket => bucket.month === month)
  const partners = selected ? [...selected.partners].sort((a, b) => b.expectedCommission - a.expectedCommission || a.name.localeCompare(b.name, 'ko')) : []

  return <section className="monthly-commission" aria-label="월별 예상 정산 수수료">
    <header className="monthly-commission-heading">
      <div><h3>예상 정산 수수료</h3></div>
      <label className="monthly-commission-period"><CalendarDays size={16} aria-hidden="true"/><span>정산월</span><select aria-label="예상 정산월" value={month} onChange={event => setChosenMonth(event.target.value)}>{months.map(value => <option key={value} value={value}>{monthLabel(value)}</option>)}</select></label>
    </header>

    <div className="monthly-commission-summary">
      <div className="monthly-commission-selected" aria-live="polite"><strong>{financialBasisCount > 0 && !selected ? '기준 확인 필요' : won(selected?.expectedCommission || 0)}</strong><small>{selected ? `구매완료 ${selected.customerCount.toLocaleString('ko-KR')}명` : '내역 없음'}</small></div>
      {metrics.unscheduledCustomerCount > 0 ? <div className="monthly-commission-undated needs-input"><span>배송일 미입력 {metrics.unscheduledCustomerCount.toLocaleString('ko-KR')}명</span><small>정산월 미정 <strong>{won(metrics.unscheduledExpectedCommission)}</strong></small></div> : null}
    </div>
    {metrics.basisRequiredCount > 0 ? <p className="monthly-commission-note" role="status">기준 고객 확인 {metrics.basisRequiredCount.toLocaleString('ko-KR')}묶음{operationalBasisCount > 0 ? ' · 판매 입력 없음 '+operationalBasisCount.toLocaleString('ko-KR')+'묶음' : ''}</p> : null}

    <details className="monthly-commission-details">
      <summary><i className="details-toggle-mark" aria-hidden="true"/><strong>정산 내역</strong><small>{partners.length.toLocaleString('ko-KR')}개 업체{metrics.unscheduledCustomerCount > 0 ? ` · 미입력 ${metrics.unscheduledCustomerCount.toLocaleString('ko-KR')}명` : ''}</small></summary>
      <div className="monthly-commission-detail-body">
        {metrics.basisRequiredCount > 0 ? <section className="monthly-commission-missing monthly-commission-basis-review" aria-label="묶음 기준 고객 확인"><h4>기준 고객 확인</h4><ul>{basisReviews.map(review => <li key={review.lead.id}><div><strong>{review.members.map(customerDisplayLabel).join(' · ')}</strong><small>{review.month ? monthLabel(review.month)+' 접수 · ' : ''}{review.hasSales ? '판매 정보 있음' : '판매 입력 없음'}</small><p>{review.summary}</p></div><button type="button" className="monthly-commission-customer" aria-label={customerDisplayLabel(review.lead)+' 묶음 기준 확인'} onClick={() => selectOriginal(review.lead)}>확인하기<ArrowUpRight size={13} aria-hidden="true"/></button></li>)}</ul></section> : null}
        {partners.length > 0 ? <div className="monthly-commission-table-scroll"><table className="monthly-commission-table"><caption>{monthLabel(month)} 정산</caption><thead><tr><th scope="col">제휴업체</th><th scope="col">구매완료 고객</th><th scope="col">연결 접수</th><th scope="col">예상 수수료</th></tr></thead><tbody>{partners.map(partner => <tr key={partner.name}><td>{partner.name || '업체 미입력'}</td><td>{partner.customerCount.toLocaleString('ko-KR')}명</td><td>{partner.caseCount.toLocaleString('ko-KR')}건</td><td className="monthly-commission-money">{won(partner.expectedCommission)}</td></tr>)}</tbody><tfoot><tr><th scope="row" colSpan={3}>합계</th><td className="monthly-commission-money">{won(selected?.expectedCommission || 0)}</td></tr></tfoot></table></div> : <p className="monthly-commission-empty">정산 내역이 없습니다.</p>}
        {metrics.unscheduledCustomerCount > 0 ? <section className="monthly-commission-missing" aria-label="배송예정일 입력이 필요한 고객"><h4>배송일 입력</h4><div className="monthly-commission-table-scroll"><table className="monthly-commission-table monthly-commission-customers" aria-label="배송일 미입력 고객"><thead><tr><th scope="col">고객</th><th scope="col">제휴업체</th><th scope="col">담당자</th><th scope="col">예상 수수료</th></tr></thead><tbody>{metrics.unscheduledLeads.map(lead => <tr key={lead.id}><td><button type="button" className="monthly-commission-customer" aria-label={`${customerDisplayLabel(lead)} 배송예정일 입력`} title={`${customerDisplayLabel(lead)} 배송예정일 입력`} onClick={() => selectOriginal(lead)}><span>{customerDisplayLabel(lead)}<ArrowUpRight size={13} aria-hidden="true"/></span></button></td><td>{lead.partnerName || '업체 미입력'}</td><td>{lead.manager || '미배정'}</td><td className="monthly-commission-money">{won(expectedRebateFor(lead))}</td></tr>)}</tbody></table></div></section> : null}
        {metrics.unfinishedCustomerCount > 0 ? <p className="monthly-commission-note">구매완료 전 {metrics.unfinishedCustomerCount.toLocaleString('ko-KR')}명 제외</p> : null}
      </div>
    </details>
  </section>
}
