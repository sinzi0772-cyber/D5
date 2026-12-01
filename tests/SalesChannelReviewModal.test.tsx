import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { SalesChannelReviewModal } from '../src/components/SalesChannelReviewModal.tsx'
import { groupSalesChannelReviewItems, type SalesChannelReviewItem } from '../src/lib/salesChannelReview.ts'

const mismatch: SalesChannelReviewItem = {
  key: 'mismatch', caseKey: 'case:fixture', leadId: 'a', status: 'mismatch',
  customerLabel: '가** / 3101', partnerName: '테스트 업체', kind: 'subscription',
  intakeDate: '2026-09-18', period: '2026-10', channel1: '고객인증서비스(웨딩)',
  channel2: '웨딩매장행사', managerLabel: '테스트 담당',
}
const sameRoute = { ...mismatch, key: 'same-cash-route', kind: 'lumpSum' as const }
const pairs = Object.freeze([Object.freeze(mismatch), Object.freeze(sameRoute)])
const combined = groupSalesChannelReviewItems(pairs)
const markup = renderToStaticMarkup(<SalesChannelReviewModal cards={combined} onClose={() => undefined} onSelectLead={() => undefined}/>)
assert.equal(combined.length, 1)
assert.ok(markup.includes('role="dialog"') && markup.includes('판매경로 점검 · 1개') && markup.includes('경로 불일치 1건'))
assert.ok(markup.includes('가** / 3101') && markup.includes('접수일 <time dateTime="2026-09-18">2026.09.18</time>'))
assert.ok(markup.includes('<dt>판매경로 1</dt>') && markup.includes('<dt>판매경로 2</dt>'))
assert.ok(markup.includes('class="different">웨딩매장행사') && markup.includes('일시불·구독 · 2026.10'))
assert.ok(markup.includes('제휴업체 연결 고객의 확정·가예약·예약 주문 판매경로를 확인합니다.'))
assert.equal((markup.match(/고객 상세 확인/g) ?? []).length, 1)
assert.equal((markup.match(/웨딩매장행사/g) ?? []).length, 1)
for (const text of ['직원 확인', '수기 경로', '경로 확인 필요', '원본에서 확인해주세요', '미확인']) assert.ok(!markup.includes(text), text)
for (const other of [
  { ...sameRoute, leadId: 'another-saved-record' }, { ...sameRoute, period: '2026-11' },
  { ...sameRoute, channel2: '다른 판매경로' },
]) assert.equal(groupSalesChannelReviewItems([mismatch, other]).length, 2)
const legacyStaffCorrection = { ...sameRoute, staffRoute: { channel1: '직원 경로 1', channel2: '직원 경로 2' } }
const ignoredStaff = groupSalesChannelReviewItems([mismatch, legacyStaffCorrection])
assert.equal(ignoredStaff.length, 1, 'Staff correction metadata never splits the same Excel findings')
assert.ok(!JSON.stringify(ignoredStaff).includes('staffRoute'), 'Popup projection drops historical staff routes')
const pendingRows: SalesChannelReviewItem[] = [
  { ...mismatch, key: 'tentative', kind: 'lumpSum', orderStage: 'tentative' },
  { ...mismatch, key: 'reserved', kind: 'lumpSum', orderStage: 'reservation' },
  { ...mismatch, key: 'both-pending', kind: 'lumpSum', orderStage: 'tentative-and-reservation' },
]
const pendingMarkup = renderToStaticMarkup(<SalesChannelReviewModal cards={groupSalesChannelReviewItems(pendingRows)} onClose={() => undefined} onSelectLead={() => undefined}/>)
assert.ok(pendingMarkup.includes('일시불 · 가예약 주문 · 2026.10'))
assert.ok(pendingMarkup.includes('일시불 · 예약 주문 · 2026.10'))
assert.ok(pendingMarkup.includes('일시불 · 가예약·예약 주문 · 2026.10'))
assert.equal((pendingMarkup.match(/고객 상세 확인/g) ?? []).length, 3)
console.log('Sales route popup shows only original mismatch paths, ignores staff routes and preserves distinct pending-stage findings')