import assert from 'node:assert/strict'
import { renderToStaticMarkup } from 'react-dom/server'
import { MonthlyReport } from '../src/components/MonthlyReport.tsx'
import { buildMonthlyReport } from '../src/lib/monthlyReport.ts'
import { getDefaultExecutiveMonth } from '../src/lib/executiveMetrics.ts'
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

const calendarRender = (leads: Lead[], today: string, month = getDefaultExecutiveMonth(leads, today)) => renderToStaticMarkup(<MonthlyReport report={buildMonthlyReport(leads, month, today)} partnerLabel="전체 제휴업체" actions={{ unassigned: 0, overdue: 0, stale: 0, unique: 0 }} selectedQueue={null} onSelectQueue={() => undefined}/>)
const novemberOnly = [prior, lead('older-month', { registeredAt: '2026-10-01', status: '구매완료', purchaseType: '일시불', lumpSumAmount: 99_000_000 })]
const calendarMonth = getDefaultExecutiveMonth(novemberOnly, '2026-12-13')
const calendarModel = buildMonthlyReport(novemberOnly, calendarMonth, '2026-12-13')
assert.equal(calendarModel.month, '2026-12')
assert.equal(calendarModel.current.cases, 0)
assert.equal(calendarModel.previousMonth, '2026-11')
assert.equal(calendarModel.previous?.sales, 100_000, 'December compares actual November data, never October values renamed as November')
const calendarHtml = calendarRender(novemberOnly, '2026-12-13')
assert.ok(calendarHtml.includes('2026년 12월') && calendarHtml.includes('당월 (12월)') && calendarHtml.includes('전월 (11월)'))
assert.equal(calendarHtml.includes('99,000,000원'), false)
const historyHtml = calendarRender(novemberOnly, '2026-12-13', '2026-11')
assert.ok(historyHtml.includes('2026년 11월') && historyHtml.includes('10월'))
assert.equal(historyHtml.includes('당월 ('), false, 'Manually chosen historical months are not mislabeled the real current month')
const januaryRows = [lead('december', { registeredAt: '2026-12-01', status: '구매완료', purchaseType: '일시불', lumpSumAmount: 15_000_000 }), ...novemberOnly]
const januaryModel = buildMonthlyReport(januaryRows, getDefaultExecutiveMonth(januaryRows, '2027-01-13'), '2027-01-13')
assert.equal(januaryModel.previousMonth, '2026-12')
assert.equal(januaryModel.previous?.sales, 15_000_000)
const januaryHtml = calendarRender(januaryRows, '2027-01-13')
assert.ok(januaryHtml.includes('당월 (1월)') && januaryHtml.includes('전월 (2026년 12월)'))
console.log('Calendar report: current December/prior November, empty current month, historical selection and January year rollover passed')
