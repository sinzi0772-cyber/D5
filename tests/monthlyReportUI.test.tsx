import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { MonthlyReport } from '../src/components/MonthlyReport.tsx'
import { buildMonthlyReport } from '../src/lib/monthlyReport.ts'
import type { Lead } from '../src/types.ts'
const lead = (id: string, changes: Partial<Lead> = {}): Lead => ({ id, registeredAt: '2026-12-01', updatedAt: '2026-12-01', customerName: '검증고객', phoneLast4: '0000', gender: '미입력', partnerName: 'A 업체', appointmentType: '이업종제휴', status: '관리중', visitState: '미정', ...changes })
const render = (leads: Lead[], month = '2026-12', partner?: string) => renderToStaticMarkup(<MonthlyReport report={buildMonthlyReport(leads, month, '2026-12-12', partner)} partnerLabel={partner || '전체 제휴업체'} actions={{ unassigned: 0, overdue: 0, stale: 0, unique: 0 }} selectedQueue={null} onSelectQueue={() => undefined}/>)
const card = (html: string, label: string) => html.match(new RegExp('<article[^>]*><h4>' + label + '[\\s\\S]*?</article>'))?.[0] || ''
const prior = lead('prior', { registeredAt: '2026-11-01', status: '구매완료', purchaseType: '일시불', lumpSumAmount: 100_000 })
const emptyCurrent = render([prior])
assert.match(card(emptyCurrent, '구매율'), /100%/, 'A known previous purchase rate keeps its percent unit when current denominator is zero')
const scopedZero = render([prior, lead('foreign', { partnerName: 'B 업체' })], '2026-12', 'B 업체')
assert.match(card(scopedZero, '구매율'), /전월 접수 없음/, 'Known scoped zero is not mislabeled missing source data')
const unresolved = [lead('p1', { registeredAt: '2026-11-01', caseGroupId: 'prior-group', status: '구매완료', purchaseType: '일시불', lumpSumAmount: 100_000 }), lead('p2', { registeredAt: '2026-11-01', caseGroupId: 'prior-group', status: '구매완료', purchaseType: '일시불', lumpSumAmount: 200_000 })]
const pendingPrevious = card(render([...unresolved, lead('current', { status: '구매완료', purchaseType: '일시불', lumpSumAmount: 500_000 })]), '총판매금액')
assert.match(pendingPrevious, /전월 기준 확인 필요/)
assert.doesNotMatch(pendingPrevious, /전월 자료 없음|\/ \+/, 'Unresolved prior basis cannot become an invented zero-growth comparison')
const future = render([prior], '2027-01')
assert.match(future, /접수 기간 전/)
assert.doesNotMatch(future, /1~0/)
const actual = [prior, lead('current', { note: '수기 메모 유지', purchaseType: '일시불', lumpSumAmount: 123_000 })]
const before = JSON.stringify(actual)
const report = render(actual)
assert.match(report, /aria-label="월별 상세 보고서"/)
assert.match(report, /접수일 기준 · 현재 상태/)
assert.match(report, /role="img"/)
assert.equal((report.match(/<article /g) || []).length, 4)
assert.equal((report.match(/<table /g) || []).length, 2)
assert.equal(JSON.stringify(actual), before)
console.log('monthlyReport UI: honest null/zero/basis labels, rate units, future period, accessible report and source preservation passed')
