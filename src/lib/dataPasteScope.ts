import type { DataPasteInput } from './dataPasteTypes'
import type { RawPasteIssue } from './rawPasteImport'
import { readTsv } from './salesRaw'
import { normalizePurchaseDate } from './purchaseDates'
import { APPOINTMENT_PASTE_HEADERS, appointmentPasteDate } from './appointmentPasteImport'
import { isPartnerAppointmentType } from './partnerAppointments'

const normalizeHeader = (value: string) => value.normalize('NFKC').replace(/[\s\uFEFF"']/g, '')
const cashHeaders = ['주문번호', '고객명', '핸드폰번호', '판매금액', '판매경로1', '판매경로2', '주문확정여부', '주문일자']
const detailHeaders = ['주문번호', '라인', '주문일자', '구매고객명', '구매고객휴대폰번호', '판매금액', '판매경로1', '판매경로2', '주문상태']
const subscriptionHeaders = ['구매고객명', '전화번호', '주문일자', '멤버십혜택기준금액', '주문상태']

/** Determines scope from source dates; it never attests that a pasted month is complete. */
export function inferDataPasteScope(input: Pick<DataPasteInput, 'kind' | 'text'>): { period?: string; issues: RawPasteIssue[] } {
  const parsed = readTsv(input.text)
  const issues: RawPasteIssue[] = parsed.issues.map(issue => ({ ...issue, blocking: issue.severity === 'error' }))
  const fail = (code: string, message: string, rowNumber?: number) => issues.push({ code, message, rowNumber, severity: 'error', blocking: true })
  const isAppointments = input.kind === 'appointments'
  const expected = isAppointments ? [APPOINTMENT_PASTE_HEADERS.map(normalizeHeader)] : input.kind === 'subscription' ? [subscriptionHeaders] : [detailHeaders, cashHeaders]
  const headerIndex = parsed.records.findIndex((record, index) => index < 20 && expected.some(columns => {
    const header = record.fields.map(normalizeHeader)
    return isAppointments ? header.length === columns.length && header.every((name, col) => name === columns[col]) : columns.every(column => header.includes(column))
  }))
  if (headerIndex < 0) { fail('scope-missing-columns', '자료 종류에 맞는 엑셀 제목 행부터 전체 열을 복사해주세요.'); return { issues } }
  const header = parsed.records[headerIndex].fields.map(normalizeHeader)
  if (header.some((name, index) => name && header.indexOf(name) !== index)) { fail('scope-duplicate-columns', '열 제목이 중복되어 대상 월을 확인할 수 없습니다.'); return { issues } }
  const periods = new Set<string>()
  let admitted = 0
  for (const record of parsed.records.slice(headerIndex + 1)) {
    if (record.fields.length !== header.length) { fail('scope-column-count', '제목과 열 개수가 다릅니다. 전체 열을 다시 복사해주세요.', record.line); continue }
    const field = (name: string) => (record.fields[header.indexOf(name)] ?? '').trim()
    if (isAppointments) {
      if (!/(?:^|[^A-Za-z0-9])D5(?:$|[^A-Za-z0-9])/i.test(field('등록지점').normalize('NFKC'))) continue
      if (!isPartnerAppointmentType(field('약속유형').normalize('NFKC').replace(/\s/g, ''))) continue
    } else {
      const identityEmpty = input.kind === 'subscription'
        ? !field('구매고객명') && !field('전화번호') && !field('BEST주문번호') && !field('LGE주문번호') && !field('계약번호')
        : !field(header.includes('구매고객명') ? '구매고객명' : '고객명') && !field('주문번호')
      const totalRow = identityEmpty && (record.fields.some(value => /^(합계|총계|총합계)$/.test(value.trim()))
        || input.kind === 'subscription' && !field('주문일자') && /^-?[\d,\s원₩()]+$/.test(field('멤버십혜택기준금액')))
      if (totalRow) continue
    }
    admitted++
    const date = isAppointments ? appointmentPasteDate(field('입력일자')) : normalizePurchaseDate(field('주문일자'))
    if (!date) fail('scope-invalid-date', (isAppointments ? '입력일자' : '주문일자') + '가 비어 있거나 올바르지 않아 대상 월을 확인할 수 없습니다.', record.line)
    else periods.add(date.slice(0, 7))
  }
  if (!admitted) fail('scope-empty-source', isAppointments ? '반영할 D5 제휴 약속사항이 없습니다.' : '반영할 주문 자료가 없습니다.')
  if (admitted > 20000) fail('scope-too-many-rows', '한 번에 20,000행까지 확인할 수 있습니다.')
  if (periods.size > 1) fail('scope-mixed-months', '여러 월의 자료가 섞여 있습니다. 한 달의 전체 자료만 복사해주세요.')
  return { period: issues.some(issue => issue.blocking) ? undefined : [...periods][0], issues }
}
