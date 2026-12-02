import type { Lead, AppointmentType } from '../types'
import { readTsv, customerIdentityKey, maskCustomerName } from './salesRaw'
import { canonicalPartnerName } from './partners'
import { isPartnerAppointmentType } from './partnerAppointments'
import type { RawPasteIssue, RawPasteRow, RawPasteOptions, RawPastePlan } from './rawPasteImport'

export interface AppointmentPasteInput { kind: 'appointments'; period: string; text: string; completeMonth?: boolean }
export interface AppointmentPasteOptions extends RawPasteOptions { hash: (text: string) => string; actorId?: string }
export interface AppointmentPasteSource {
  sourceId: string; registeredAt: string; visitScheduledDate: string; appointmentType: Exclude<AppointmentType, '미선택'>
  customerName: string; phoneLast4: string; partnerName: string; appointmentStatus: '완료' | '취소' | '진행중'
}
export interface AppointmentPasteRow extends RawPasteRow {
  registeredAt?: string; visitScheduledDate?: string; appointmentType?: string; appointmentStatus?: string; sourceId?: string
  action?: 'create' | 'update'
}
export interface AppointmentPastePatch {
  leadId: string
  fields: Pick<Lead, 'updatedAt'> & Pick<Partial<Lead>, 'appointmentSourceId' | 'appointmentType' | 'visitScheduledDate'>
}
export interface AppointmentPasteCreation { leadId: string; fields: Record<string, unknown> }
export interface AppointmentPastePlan {
  patches: AppointmentPastePatch[]; creates: AppointmentPasteCreation[]; rows: AppointmentPasteRow[]; issues: RawPasteIssue[]
  summary: RawPastePlan['summary'] & { newCount: number; excluded: number; duplicateRows: number }
}
export type AppointmentPasteRecord = Lead | { id: string; data: Record<string, unknown> }
export const APPOINTMENT_PASTE_HEADERS = [
  '등록지점', '등록사원', '입력일자', '약속일자', '알림일자', '약속 유형', '약속내용', '프리미엄상담',
  '약속 고객명', '전화번호', '멤버십등급', '상담예약 번호', '약속 상태', '약속사항변경', '', '',
  '완료/취소일', '매장 방문 알림톡 발송 여부', '매장 방문 알림톡 발송 일시',
] as const
const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const normalizeHeader = (text: string) => text.normalize('NFKC').replace(/[\s\uFEFF]/g, '')
const clean = (text: string) => text.normalize('NFKC').trim()
const missing = (value: unknown) => value === undefined || value === null || typeof value === 'string' && !value.trim()
const stable = (value: unknown) => JSON.stringify(value)
const identity = (data: Record<string, unknown> | AppointmentPasteSource) => typeof data.customerName === 'string' && typeof data.phoneLast4 === 'string' ? customerIdentityKey(data.customerName, data.phoneLast4) : ''
const company = (value: unknown) => typeof value === 'string' ? canonicalPartnerName(value) : ''
const validId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 200 && value.trim() === value && !value.includes('/')

/** Dates and hashes deliberately match the earlier approved appointment imports. */
export function appointmentPasteDate(value: string): string {
  const match = value.trim().match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:[ T](?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?)?$/)
  if (!match || match[1] === '0000') return ''
  const date = match[1] + '-' + match[2].padStart(2, '0') + '-' + match[3].padStart(2, '0')
  const instant = new Date(date + 'T00:00:00Z')
  return Number.isFinite(instant.getTime()) && instant.toISOString().slice(0, 10) === date ? date : ''
}
function safeCompany(value: string): string {
  const valueText = clean(value)
  if (!valueText || valueText.length > 180 || /[\r\n\t@]|https?:\/\//i.test(valueText)) return ''
  if (/(?:0\d{1,2}[-.\s]?\d{3,4}[-.\s]?\d{4}|\d{10,15})/.test(valueText)) return ''
  if (/^[\d\s.,:+()_-]+$/.test(valueText) || /^\d{2,4}[-./]\d{1,2}[-./]\d{1,2}/.test(valueText)) return ''
  if (/(?:고객|전화|연락처|신랑|신부|휴대폰|핸드폰|예약번호)\s*[:：]/.test(valueText)) return ''
  if (/^[가-힣*＊]{2,4}(?:\s*님)?$/.test(valueText) && !/(?:웨딩|회사|컴즈|컴퍼니|스튜디오)/.test(valueText)) return ''
  return valueText
}
function sourceCompany(type: AppointmentPasteSource['appointmentType'], memo: string): string {
  if (type === '이업종제휴') {
    const segments = memo.split('/')
    return segments.length >= 3 && segments[0].trim() && segments[2].trim() ? safeCompany(segments[1]) : ''
  }
  const match = memo.match(/제휴업체명\s*[:：]\s*(.+?)(?=\s*-\s*행사명\s*[:：]|$)/u)
  return match ? safeCompany(match[1]) : ''
}
export function appointmentPasteTargetId(source: AppointmentPasteSource): string {
  const match = source.sourceId.match(/^([a-z]{3}\d{4})-([a-f0-9]{64})$/)
  if (!match || match[1] !== months[Number(source.registeredAt.slice(5, 7)) - 1] + source.registeredAt.slice(0, 4)) throw new Error('INVALID_APPOINTMENT_SOURCE')
  return 'appointment-' + source.registeredAt.slice(0, 7).replace('-', '') + '-' + match[2]
}
function sourceRow(source: AppointmentPasteSource): AppointmentPasteRow {
  return { customerName: source.customerName, phoneLast4: source.phoneLast4, partnerName: source.partnerName, disposition: 'held', registeredAt: source.registeredAt, visitScheduledDate: source.visitScheduledDate, appointmentType: source.appointmentType, appointmentStatus: source.appointmentStatus, sourceId: source.sourceId }
}
function newDocument(source: AppointmentPasteSource, options: AppointmentPasteOptions): Record<string, unknown> {
  const asOfDate = new Date(Date.parse(options.now) + 9 * 60 * 60 * 1000).toISOString().slice(0, 10)
  const canceled = source.appointmentStatus === '취소'
  const actor = options.actorId || 'staff-import:appointments:' + (options.actorEmployeeNo || 'admin')
  return {
    registeredAt: source.registeredAt, customerName: source.customerName, phoneLast4: source.phoneLast4, gender: '미입력',
    visitScheduledDate: source.visitScheduledDate, deliveryScheduledDate: null, appointmentType: source.appointmentType, appointmentSourceId: source.sourceId,
    partnerName: source.partnerName, billToCode: null, lgeSubchannel: '이업종_혼수(H)', manager: null, managerEmployeeNo: null, plannerName: null,
    status: canceled ? '취소' : '관리중', visitState: canceled ? '일정취소' : source.visitScheduledDate > asOfDate ? '예정' : source.appointmentStatus === '완료' ? '방문' : '미정',
    purchaseType: '미선택', purchaseAmount: null, lumpSumAmount: null, subscriptionAmount: null, note: null, memoHistory: [],
    createdBy: actor, createdAt: options.now, updatedBy: actor, updatedAt: options.now,
  }
}

/** Pure clipboard planning. Full phone, memo, reservation and source rows never leave this call. */
export function buildAppointmentPastePlan(input: AppointmentPasteInput, records: readonly AppointmentPasteRecord[], options: AppointmentPasteOptions): AppointmentPastePlan {
  const result: AppointmentPastePlan = { patches: [], creates: [], rows: [], issues: [], summary: { inputRows: 0, customers: 0, updated: 0, unchanged: 0, held: 0, unmatched: 0, outOfScope: 0, errorCount: 0, warningCount: 0, ready: false, newCount: 0, excluded: 0, duplicateRows: 0 } }
  const issue = (code: string, message: string, rowNumber?: number, blocking = false) => result.issues.push({ code, message, rowNumber, severity: blocking ? 'error' : 'warning', blocking })
  if (!input || input.kind !== 'appointments' || typeof input.period !== 'string' || !/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(input.period) || typeof input.text !== 'string' || input.text.length > 4000000) issue('invalid-input', '약속사항 자료와 접수월을 확인해주세요.', undefined, true)
  if (input?.completeMonth !== true && options?.validatedScope !== 'detected-month') issue('complete-month-required', '선택한 접수월 전체 자료를 복사했는지 확인해주세요.', undefined, true)
  if (!options || typeof options.now !== 'string' || !Number.isFinite(Date.parse(options.now)) || !/^[a-f0-9]{64}$/.test(options.sourceHash || '') || typeof options.hash !== 'function') issue('invalid-source', '약속사항 확인을 다시 진행해주세요.', undefined, true)
  if (!options?.canManageAll && !options?.actorEmployeeNo) issue('missing-actor', '다시 로그인한 뒤 약속사항을 확인해주세요.', undefined, true)
  const existing = records.map(record => 'data' in record ? { id: record.id, data: record.data as Record<string, unknown> } : { id: record.id, data: record as unknown as Record<string, unknown> })
  if (existing.some(record => !validId(record.id) || !record.data || typeof record.data !== 'object' || Array.isArray(record.data)) || new Set(existing.map(record => record.id)).size !== existing.length) issue('invalid-existing-records', '고객 목록을 새로 불러온 뒤 다시 확인해주세요.', undefined, true)
  if (!result.issues.some(item => item.blocking)) {
    const parsed = readTsv(input.text)
    result.issues.push(...parsed.issues.map(item => ({ ...item, blocking: item.severity === 'error' })))
    const headerIndex = parsed.records.findIndex((record, index) => index < 20 && record.fields.length === APPOINTMENT_PASTE_HEADERS.length && record.fields.every((value, col) => normalizeHeader(value) === normalizeHeader(APPOINTMENT_PASTE_HEADERS[col])))
    if (headerIndex < 0) issue('missing-columns', '약속사항 관리 엑셀의 제목 행부터 전체 열을 함께 복사해주세요.', undefined, true)
    else {
      const dataRows = parsed.records.slice(headerIndex + 1)
      result.summary.inputRows = dataRows.length
      if (!dataRows.length) issue('empty-source', '붙여넣은 약속사항 자료가 없습니다.', undefined, true)
      if (dataRows.length > 20000) issue('too-many-rows', '한 번에 20,000행까지 확인할 수 있습니다.', undefined, true)
      const byBooking = new Map<string, { source: AppointmentPasteSource; rowNumber: number; conflict: boolean }>()
      const invalidRows: AppointmentPasteRow[] = []
      let d5Rows = 0
      for (const [recordIndex, record] of dataRows.entries()) {
        const fields = record.fields, rowNumber = headerIndex + recordIndex + 2
        if (fields.length !== APPOINTMENT_PASTE_HEADERS.length) { issue('column-count', '제목과 열 개수가 다릅니다. 전체 열을 다시 복사해주세요.', rowNumber, true); continue }
        if (!/(?:^|[^A-Za-z0-9])D5(?:$|[^A-Za-z0-9])/i.test(clean(fields[0]))) { result.summary.excluded++; continue }
        d5Rows++
        const type = clean(fields[5]).replace(/\s/g, '')
        if (!isPartnerAppointmentType(type)) { result.summary.excluded++; continue }
        const registeredAt = appointmentPasteDate(fields[2]), visitScheduledDate = appointmentPasteDate(fields[3])
        const appointmentStatus = clean(fields[12]), customerName = maskCustomerName(fields[8])
        const phoneText = clean(fields[9]), phoneDigits = phoneText.replace(/\D/g, ''), phoneLast4 = phoneDigits.slice(-4)
        const safeName = /^[\p{L}](?:\*+[\p{L}]?)?$/u.test(customerName)
        const identityKey = safeName ? customerIdentityKey(customerName, phoneLast4) : ''
        const sourceSpelling = sourceCompany(type, fields[6]), partnerName = sourceSpelling ? canonicalPartnerName(sourceSpelling) : ''
        const safeRow: AppointmentPasteRow = { customerName: safeName ? customerName : '', phoneLast4: /^\d{4}$/.test(phoneLast4) ? phoneLast4 : '', disposition: 'held', registeredAt, visitScheduledDate, appointmentType: type }
        const hold = (reason: string, code: string) => { safeRow.reason = reason; invalidRows.push(safeRow); issue(code, reason, rowNumber) }
        if (!registeredAt || registeredAt.slice(0, 7) !== input.period) { hold('선택한 접수월과 입력일자가 다릅니다.', 'wrong-period'); issue('wrong-period-scope', '선택한 접수월과 다른 행이 있습니다. 해당 월 전체 자료를 다시 확인해주세요.', rowNumber, true); continue }
        if (!visitScheduledDate) { hold('약속일자를 확인해주세요.', 'invalid-visit-date'); continue }
        if (!['완료', '취소', '진행중'].includes(appointmentStatus)) { hold('확인되지 않은 약속 상태입니다.', 'unsupported-status'); continue }
        if (!identityKey || !customerName || customerName.length > 60 || phoneDigits.length < 4 || phoneDigits.length > 15 || !/^[+()\d\s.*＊-]+$/.test(phoneText)) { hold('고객명과 연락처 뒷자리를 확인해주세요.', 'invalid-identity'); continue }
        if (!partnerName) { hold('약속내용에서 제휴업체명을 확인할 수 없습니다.', 'unstructured-company'); continue }
        safeRow.partnerName = partnerName
        const reservation = clean(fields[11])
        // Keep source spelling for hash compatibility; only the approved iWedding alias is canonicalized.
        const hashPartnerName = partnerName === '(주)아이패밀리에스씨' ? partnerName : sourceSpelling
        let digest: string
        try { digest = options.hash(JSON.stringify([identityKey, registeredAt, type, hashPartnerName, reservation])) } catch { issue('invalid-hash', '약속사항 확인을 다시 진행해주세요.', undefined, true); continue }
        if (!/^[a-f0-9]{64}$/.test(digest)) { issue('invalid-hash', '약속사항 확인을 다시 진행해주세요.', undefined, true); continue }
        const source: AppointmentPasteSource = { sourceId: months[Number(registeredAt.slice(5, 7)) - 1] + registeredAt.slice(0, 4) + '-' + digest, registeredAt, visitScheduledDate, appointmentType: type, customerName, phoneLast4, partnerName, appointmentStatus: appointmentStatus as AppointmentPasteSource['appointmentStatus'] }
        const bookingKey = JSON.stringify([identityKey, registeredAt, type, partnerName, reservation])
        const previous = byBooking.get(bookingKey)
        if (previous) {
          if (stable({ ...previous.source, sourceId: source.sourceId }) === stable(source)) result.summary.duplicateRows++
          else { previous.conflict = true; issue('conflicting-duplicate-source', '같은 약속의 내용이 서로 달라 반영을 보류합니다.', rowNumber) }
        } else byBooking.set(bookingKey, { source, rowNumber, conflict: false })
      }
      if (!d5Rows && dataRows.length) issue('no-d5-rows', 'D5 지점으로 등록된 약속사항이 없습니다.')
      const proposals: { source: AppointmentPasteSource; row: AppointmentPasteRow; target?: { id: string; data: Record<string, unknown> }; targetId: string }[] = []
      for (const booking of byBooking.values()) {
        const { source } = booking, row = sourceRow(source)
        result.rows.push(row)
        if (booking.conflict) { row.reason = '같은 약속의 완료·취소 또는 일정이 서로 다릅니다. 원본 확인이 필요합니다.'; continue }
        const targetId = appointmentPasteTargetId(source)
        const bySource = existing.filter(record => record.data.appointmentSourceId === source.sourceId)
        const byId = existing.filter(record => record.id === targetId)
        if (bySource.length > 1 || byId.length > 1 || bySource.length === 1 && byId.length === 1 && bySource[0].id !== byId[0].id) { row.reason = '같은 원본에 연결된 고객이 여러 명입니다.'; continue }
        let target = bySource[0] || byId[0]
        if (!target) {
          const sameDate = existing.filter(record => identity(record.data) === identity(source) && record.data.registeredAt === source.registeredAt)
          const sameCompany = sameDate.filter(record => company(record.data.partnerName) === source.partnerName)
          const compatible = sameCompany.filter(record => missing(record.data.appointmentType) || record.data.appointmentType === '미선택' || record.data.appointmentType === source.appointmentType)
          if (compatible.length > 1) { row.reason = '같은 고객의 접수가 여러 건입니다. 기준 고객을 먼저 확인해주세요.'; continue }
          if (compatible.length === 1) target = compatible[0]
          else if (!sameCompany.length && sameDate.length) { row.reason = '같은 접수일의 기존 제휴업체와 다릅니다.'; continue }
        }
        if (target) {
          row.leadId = target.id
          if (typeof target.data.visitScheduledDate === 'string' && !missing(target.data.visitScheduledDate)) row.visitScheduledDate = target.data.visitScheduledDate
          if (isPartnerAppointmentType(target.data.appointmentType)) row.appointmentType = target.data.appointmentType
          if (identity(target.data) !== identity(source) || target.data.registeredAt !== source.registeredAt || company(target.data.partnerName) !== source.partnerName || !missing(target.data.appointmentType) && target.data.appointmentType !== '미선택' && target.data.appointmentType !== source.appointmentType) { row.reason = '기존 고객의 식별정보·접수일·업체·접수방법과 일치하지 않습니다.'; continue }
          if (!options.canManageAll && target.data.managerEmployeeNo !== options.actorEmployeeNo) { row.disposition = 'out-of-scope'; row.reason = '담당 고객의 접수 정보만 업데이트할 수 있습니다.'; continue }
        } else if (!options.canManageAll) { row.disposition = 'out-of-scope'; row.reason = '새 고객 등록은 전체 관리 권한이 필요합니다.'; continue }
        proposals.push({ source, row, target, targetId: target?.id || targetId })
      }
      result.rows.push(...invalidRows)
      const targetCounts = new Map<string, number>()
      for (const proposal of proposals) targetCounts.set(proposal.targetId, (targetCounts.get(proposal.targetId) || 0) + 1)
      for (const { source, row, target, targetId } of proposals) {
        if (targetCounts.get(targetId)! > 1) { row.reason = '서로 다른 약속이 같은 기존 고객에 연결됩니다. 원본을 먼저 확인해주세요.'; continue }
        if (!target) {
          row.disposition = 'update'; row.action = 'create'; row.leadId = targetId
          result.creates.push({ leadId: targetId, fields: newDocument(source, options) })
        } else {
          const fields: AppointmentPastePatch['fields'] = { updatedAt: options.now }
          if (missing(target.data.appointmentSourceId)) fields.appointmentSourceId = source.sourceId
          if (missing(target.data.appointmentType) || target.data.appointmentType === '미선택') fields.appointmentType = source.appointmentType
          if (missing(target.data.visitScheduledDate)) fields.visitScheduledDate = source.visitScheduledDate
          row.action = 'update'
          if (Object.keys(fields).length === 1) { row.disposition = 'unchanged'; row.reason = '기존 고객의 입력 내용을 유지합니다.' }
          else { row.disposition = 'update'; row.reason = target.data.visitScheduledDate && target.data.visitScheduledDate !== source.visitScheduledDate ? '기존 일정·상태를 유지하고 비어 있는 접수 정보만 추가합니다.' : '비어 있는 접수 정보만 추가합니다.'; result.patches.push({ leadId: target.id, fields }) }
        }
      }
    }
  }
  result.summary.customers = result.rows.length
  result.summary.newCount = result.creates.length
  result.summary.updated = result.rows.filter(row => row.disposition === 'update').length
  result.summary.unchanged = result.rows.filter(row => row.disposition === 'unchanged').length
  result.summary.held = result.rows.filter(row => row.disposition === 'held').length
  result.summary.unmatched = result.rows.filter(row => row.disposition === 'unmatched').length
  result.summary.outOfScope = result.rows.filter(row => row.disposition === 'out-of-scope').length
  result.summary.errorCount = result.issues.filter(item => item.severity === 'error').length
  result.summary.warningCount = result.issues.filter(item => item.severity === 'warning').length
  result.summary.ready = result.summary.errorCount === 0 && result.patches.length + result.creates.length > 0
  if (!result.summary.ready) { result.patches = []; result.creates = [] }
  return result
}
