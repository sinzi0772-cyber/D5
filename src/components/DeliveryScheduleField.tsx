import { useEffect, useId, useRef } from 'react'
import { CalendarDays } from 'lucide-react'
import type { Lead } from '../types'
import { deliveryDateValidationMessage, expectedSettlementMonthFor, isValidDeliveryDate } from '../lib/commissionSettlement'
import { normalizeDeliveryDateInput } from '../lib/deliveryDateInput'
import { deliveryScheduleFor, isValidDeliverySchedule, rawDeliveryRequestDatesFor } from '../lib/deliverySchedule'

/** A locale-independent text field, with the browser calendar as an optional picker. */
export function DeliveryScheduleField({ lead, onChange, allowMissing = false }: { lead: Lead; onChange: (date: string) => void; allowMissing?: boolean }) {
  const id = useId()
  const textRef = useRef<HTMLInputElement>(null)
  const calendarRef = useRef<HTMLInputElement>(null)
  const date = lead.deliveryScheduledDate || ''
  const valid = isValidDeliveryDate(date)
  const deliveryError = allowMissing && !date ? null : deliveryDateValidationMessage(lead)
  const settlementMonth = expectedSettlementMonthFor(lead)
  const schedule = deliveryScheduleFor(lead)
  const source = date ? 'manual' : schedule ? 'raw' : null
  const required = !allowMissing && lead.status === '구매완료' && !schedule
  const { lumpSum, subscription } = rawDeliveryRequestDatesFor(lead)
  const sourceMonths = new Set([...lumpSum, ...subscription].map(value => value.slice(0, 7)))
  const helpId = `${id}-help`
  const sourceId = `${id}-source`
  const helpText = deliveryError || (settlementMonth ? `${settlementMonth.replace('-', '.')} 중순 정산 예상` : '')
  const invalidMessage = '배송예정일은 YYYY-MM 또는 YYYY-MM-DD로 입력해주세요.'

  useEffect(() => { textRef.current?.setCustomValidity(date && !isValidDeliverySchedule(date) ? invalidMessage : '') }, [date])

  const openCalendar = () => {
    try {
      if (calendarRef.current?.showPicker) { calendarRef.current.showPicker(); return }
    } catch { /* Text entry remains available when the browser disallows its picker. */ }
    textRef.current?.focus()
  }

  const dateLabel = (value: string) => value.length === 7
    ? value.slice(0, 4) + '년 ' + Number(value.slice(5)) + '월'
    : value.replaceAll('-', '.')

  return <div className="delivery-schedule-field">
    <label htmlFor={id}><span className="money-label"><span>배송예정일 {required && <small className="delivery-required">필수 입력</small>}</span>{source && <small id={sourceId} className={`amount-source ${source}`}>{source === 'manual' ? '수기 입력' : '전산 반영'}</small>}</span></label>
    <div className="delivery-date-control">
      <input ref={textRef} id={id} type="text" inputMode="numeric" autoComplete="off" spellCheck={false}
        aria-label="배송예정일" aria-describedby={[source && sourceId, helpText && helpId].filter(Boolean).join(' ') || undefined} required={required}
        aria-invalid={Boolean(deliveryError && date)} placeholder="YYYY-MM 또는 YYYY-MM-DD" maxLength={10}
        pattern="[0-9]{4}-[0-9]{2}(-[0-9]{2})?" value={date}
        onChange={event => {
          const next = normalizeDeliveryDateInput(event.target.value)
          event.target.setCustomValidity(next && !isValidDeliverySchedule(next) ? invalidMessage : '')
          onChange(next)
        }}/>
      <button type="button" className="delivery-calendar-button" aria-label="배송예정일 달력 열기" onClick={openCalendar}><CalendarDays size={16} aria-hidden="true"/></button>
      <input ref={calendarRef} className="delivery-native-calendar" type="date" tabIndex={-1} aria-hidden="true"
        min="0001-01-01" max="9999-12-31" value={valid ? date : ''} onChange={event => onChange(event.target.value)}/>
    </div>
    {!date && schedule && <small className="delivery-schedule-help">{schedule.length === 7 ? '배송예정월' : '배송예정일'} <time dateTime={schedule}>{dateLabel(schedule)}</time></small>}
    {helpText && <small id={helpId} className={deliveryError ? 'delivery-schedule-help delivery-schedule-error' : 'delivery-schedule-help'}>{helpText}</small>}
    {sourceMonths.size > 1 && !date && <small className="delivery-schedule-help">배송월 선택 필요</small>}
    {(lumpSum.length > 0 || subscription.length > 0) && <details className="delivery-request-details">
      <summary>배송요청일</summary>
      {([['일시불 LGE', lumpSum], ['구독', subscription]] as const).map(([label, dates]) => dates.length > 0 &&
        <small key={label} className="delivery-schedule-help">{label} {dates.map((value, index) =>
          <span key={value}>{index > 0 && ', '}<time dateTime={value}>{dateLabel(value)}</time></span>)}</small>)}
    </details>}
  </div>
}
