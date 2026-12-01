import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { ExecutiveDashboard } from '../src/components/ExecutiveDashboard.tsx'
import { MonthlyCommissionPanel } from '../src/components/MonthlyCommissionPanel.tsx'
import type { Lead } from '../src/types.ts'

const lead = (id: string, amount: number): Lead => ({ id, registeredAt: '2026-09-01', updatedAt: '2026-10-14',
  customerName: '김**', phoneLast4: '0001', gender: '미입력', partnerName: '(주)아이패밀리에스씨', appointmentType: '이업종제휴',
  status: '구매완료', visitState: '방문', caseGroupId: 'one-customer', purchaseType: '일시불', lumpSumAmount: amount,
  deliveryScheduledDate: '2026-09-30', salesRawPeriods: { '2026-09': {
    period: '2026-09', sourceHash: 'synthetic-eligible-sales', importedAt: '2026-10-14', orderCount: 1,
    confirmedOrderCount: 1, reservedOrderCount: 0, confirmedAmount: amount, reservedAmount: 0,
    eligibleConfirmedAmount: amount, eligibleReservedAmount: 0, returnAmount: 0, settlementBasisAmount: amount,
  } } })
const pending = [lead('A', 100000), lead('B', 200000)]
const before = JSON.stringify(pending)
const dashboard = renderToStaticMarkup(<ExecutiveDashboard leads={pending} partnerLabel="전체 제휴업체" month="2026-09" onSelectLead={() => undefined} onSelectManager={() => undefined}/>)
assert.ok(dashboard.includes('고객 1명'))
assert.ok(dashboard.includes('기준 고객 1명 선택 필요'))
assert.ok(dashboard.includes('기준 확인 필요'))
assert.equal(dashboard.includes('300,000'), false)
assert.equal(dashboard.includes('6,000원'), false)
const monthly = renderToStaticMarkup(<MonthlyCommissionPanel leads={pending} today="2026-10-14" onSelectLead={() => undefined}/>)
assert.ok(monthly.includes('기준 고객 확인 1묶음'))
assert.ok(monthly.includes('기준 확인 필요'))
assert.equal(monthly.includes('<strong>0원</strong>'), false, 'Pending group cannot be mistaken for a known zero forecast')
const resolved = pending.map(member => ({ ...member, caseBasisLeadId: 'A' }))
const chosen = renderToStaticMarkup(<MonthlyCommissionPanel leads={resolved} today="2026-10-14" onSelectLead={() => undefined}/>)
assert.ok(chosen.includes('2,000원'))
assert.ok(chosen.includes('구매완료 1명'))
assert.equal(chosen.includes('6,000원'), false)
assert.equal(JSON.stringify(pending), before)
console.log('caseBasis metrics UI: one customer, whole basis fee, explicit pending warning and no source mutation passed')

assert.ok(dashboard.includes('전체 제휴업체 · 2026년 9월 접수'), 'The active company/month context remains visible')
for (const helper of ['묶음 고객은 최초 접수월에 1건 집계', '묶음은 선택한 구매금액 반영', 'exec-action-note', 'exec-footer', '확인할 고객 · 업체·담당자 성과 · 접속 기록']) {
  assert.equal(dashboard.includes(helper), false, 'Repeated overview helper removed: ' + helper)
}
for (const helper of ['모든 접수월 · 배송예정월의 익익월 중순 기준', '배송일 입력 완료', '배송일 미입력은 월별 합계 제외', '실제 수령월에 따라 변동']) {
  assert.equal(chosen.includes(helper), false, 'Repeated settlement helper removed: ' + helper)
}
assert.ok(chosen.includes('aria-label="예상 정산월"'), 'The settlement month selector remains available')
assert.ok(chosen.includes('정산 내역') && chosen.includes('합계'))
assert.ok(monthly.includes('확인하기') && monthly.includes('묶음 기준 확인'), 'Unresolved cases still have their actionable review control')
const undatedLead = { ...lead('undated', 100000), caseGroupId: undefined, deliveryScheduledDate: undefined }
const undated = renderToStaticMarkup(<MonthlyCommissionPanel leads={[undatedLead]} today="2026-10-14" onSelectLead={() => undefined}/>)
assert.ok(undated.includes('배송일 미입력 1명') && undated.includes('정산월 미정'))
assert.ok(undated.includes('aria-label="김** / 0001 배송예정일 입력"'), 'Missing delivery keeps the customer action')
assert.ok(undated.includes('2,000원'), 'Reducing copy never removes an undated forecast amount')