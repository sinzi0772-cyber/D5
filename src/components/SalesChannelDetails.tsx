import type { Lead, SalesRouteCorrection, SalesRouteTarget } from '../types'
import { customerDisplayLabel } from '../lib/customerDisplay'
import { getOriginalSalesChannels, type StoredSalesChannel } from '../lib/salesChannels'
import { isApprovedSubscriptionReviewPartner } from '../lib/salesChannelReview'
import { SUBSCRIPTION_REVIEW_PARTNERS } from '../lib/subscriptionPartners'
import './SalesChannelDetails.css'

export interface SalesChannelRouteEdit {
  target: SalesRouteTarget
  correctedChannel1: string
  correctedChannel2: string
  expectedCorrection?: SalesRouteCorrection
}

export function SalesChannelDetails({ members, initiallyOpen }: {
  members: readonly Lead[]
  basisId?: string
  approvedOrderRoutes?: ReadonlyArray<{ source: Lead; row: StoredSalesChannel }>
  editableLeadId?: string
  onSaveRoute?: (edit: SalesChannelRouteEdit) => Promise<void>
  initiallyOpen?: boolean
}) {
  const rows = members.flatMap(member => getOriginalSalesChannels(member)
    .filter(row => row.kind === 'lumpSum' || isApprovedSubscriptionReviewPartner(member.partnerName, SUBSCRIPTION_REVIEW_PARTNERS))
    .map(row => ({ member, row })))
  if (!rows.length) return null
  const status = rows.some(({ row }) => row.status === 'mismatch') ? 'mismatch' : 'eligible'
  return <details className="sales-channel-details" open={initiallyOpen || undefined}>
    <summary><strong>판매경로</strong><span className={`sales-channel-state ${status}`}>{status === 'mismatch' ? '경로 불일치' : '경로 일치'}</span></summary>
    <div className="sales-channel-records">
      {rows.map(({ member, row }, index) => {
        const title = [row.kind === 'lumpSum' ? '일시불' : '구독', row.period?.replace('-', '.'),
          members.length > 1 ? customerDisplayLabel(member) : undefined].filter(Boolean).join(' · ')
        return <article key={`${member.id}-${row.kind}-${row.period}-${index}`}>
          <header><strong>{title}</strong><span className={`sales-channel-state ${row.status}`}>{row.status === 'mismatch' ? '경로 불일치' : '경로 일치'}</span></header>
          <dl aria-label="엑셀 판매경로"><div><dt>판매경로 1</dt><dd>{row.channel1}</dd></div><div><dt>판매경로 2</dt><dd>{row.channel2}</dd></div></dl>
        </article>
      })}
    </div>
  </details>
}
