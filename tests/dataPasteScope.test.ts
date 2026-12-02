import assert from 'node:assert/strict'
import { inferDataPasteScope } from '../src/lib/dataPasteScope'
import { APPOINTMENT_PASTE_HEADERS } from '../src/lib/appointmentPasteImport'
const cashHeader = ['주문번호', '라인', '주문일자', '구매고객명', '구매고객휴대폰번호', '판매금액', '판매경로1', '판매경로2', '주문상태']
const cashRow = (date = '2026-11-07') => ['ORDER', '1', date, '김**', '1111', '100000', '고객인증서비스(웨딩)', '웨딩박람회(내부)', '매출']
const text = (...rows: readonly (readonly string[])[]) => rows.map(row => row.join('\t')).join('\r\n')
const scope = (source: string) => inferDataPasteScope({ kind: 'lumpSum', text: source })
assert.equal(scope(text(cashHeader, cashRow())).period, '2026-11')
assert.equal(scope(text(['판매 조회 자료'], cashHeader, cashRow('2026.11.07 13:30:00'))).period, '2026-11')
assert(scope(text(cashHeader, cashRow(), cashRow('2026-12-01'))).issues.some(issue => issue.code === 'scope-mixed-months' && issue.blocking))
for (const date of ['', '2026-02-30', '20261107']) assert.equal(scope(text(cashHeader, cashRow(date))).period, undefined)
assert.equal(scope(text(cashHeader.slice(1), cashRow().slice(1))).period, undefined)
assert.equal(scope(text(cashHeader, cashRow().slice(1))).period, undefined)
assert.equal(scope(text(cashHeader, cashRow(), ['', '', '', '', '', '100000', '합계', '', ''])).period, '2026-11')
const subHeader = ['구매고객명', '전화번호', '주문일자', '멤버십혜택기준금액', '주문상태', 'BEST주문번호', 'BEST주문라인번호']
assert.equal(inferDataPasteScope({ kind: 'subscription', text: text(subHeader, ['김**', '1111', '2026-11-03', '20000', '주문확정', 'B1', '1'], ['', '', '', '20000', '', '', '']) }).period, '2026-11')
const appointmentRow = (date: string, branch = 'LG전자 플래그십 D5', type = '이업종제휴') => [branch, '담당', date, '2026-11-05', '', type, '소개/아이니웨딩/연결', '', '김**', '1111', '', '예약', '완료', '', '', '', '', '', '']
const appointment = (...rows: string[][]) => inferDataPasteScope({ kind: 'appointments', text: text(APPOINTMENT_PASTE_HEADERS, ...rows) })
assert.equal(appointment(appointmentRow('2026-11-03'), appointmentRow('2026-10-01', '다른 점'), appointmentRow('2026-12-02', undefined, '일반상담')).period, '2026-11', 'Only eligible D5 rows determine appointment month')
assert.equal(appointment(appointmentRow('2026-11-03', undefined, '상담예약 (이업종)')).period, '2026-11')
assert.equal(appointment(appointmentRow('2026-11-03'), appointmentRow('2026-12-03')).period, undefined)
assert.equal(appointment(appointmentRow('')).period, undefined)
assert.equal(appointment(appointmentRow('2026-11-03', 'D50')).period, undefined)
console.log('Automatic paste scope: date inference, strict headers/calendar, mixed months, totals and appointment eligibility passed')
