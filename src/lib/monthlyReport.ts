import type { Lead } from '../types'
import { caseBasisGroupsFor } from './caseBasis'
import { buildExecutiveMetrics, executiveTotalSalesFor, getExecutiveMonthCaseLeads } from './executiveMetrics'
import { canonicalPartnerName } from './partners'
import { partnerAppointmentLabel, partnerAppointmentTypes } from './partnerAppointments'

export interface MonthlyReportPeriod {
  month: string
  endDay: number
  throughDate: string | null
  cases: number
  visited: number
  completed: number
  active: number
  closed: number
  canceled: number
  sales: number
  purchaseRate: number | null
  basisRequiredCount: number
  unclassifiedCases: number
}
export interface MonthlyReportChannel {
  method: typeof partnerAppointmentTypes[number]
  label: string
  current: number
  previous: number | null
  previousFull: number | null
  change: number | null
  changeRate: number | null
}
export interface MonthlyReportChange {
  difference: number | null
  percent: number | null
}
export interface MonthlyReport {
  month: string
  previousMonth: string
  today: string
  isPartialMonth: boolean
  isFutureMonth: boolean
  current: MonthlyReportPeriod
  previous: MonthlyReportPeriod | null
  previousFull: MonthlyReportPeriod | null
  channels: MonthlyReportChannel[]
  cumulative: { day: number; current: number | null; previous: number | null }[]
  changes: Record<'cases' | 'visited' | 'completed' | 'purchaseRate' | 'sales' | 'active' | 'closed' | 'canceled', MonthlyReportChange>
  intakeTarget: { baseline: number; remaining: number; remainingDays: number; requiredDaily: number | null } | null
}

const dateOnly = (value: string): string => {
  const date = value.slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return ''
  const parsed = new Date(`${date}T00:00:00Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : ''
}
const daysInMonth = (month: string): number => {
  const [year, number] = month.split('-').map(Number)
  return new Date(Date.UTC(year, number, 0)).getUTCDate()
}
const priorMonth = (month: string): string => {
  const [year, number] = month.split('-').map(Number)
  return new Date(Date.UTC(year, number - 2, 1)).toISOString().slice(0, 7)
}
const changeFor = (current: number | null, previous: number | null): MonthlyReportChange => ({
  difference: current === null || previous === null ? null : current - previous,
  percent: current === null || previous === null || previous === 0 ? null : (current - previous) / Math.abs(previous) * 100,
})

/** Registration cohorts use today's saved outcome, not a historical month-end snapshot.
 * `today` is the caller's Asia/Seoul calendar date; no host time-zone conversion is used.
 * Resolve complete linked cases before applying date or company scope. */
export function buildMonthlyReport(leads: readonly Lead[], month: string, today: string, partnerName?: string): MonthlyReport {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new RangeError('접수월은 YYYY-MM 형식이어야 합니다.')
  const todayDate = dateOnly(today)
  if (!todayDate) throw new RangeError('기준일은 유효한 YYYY-MM-DD 날짜여야 합니다.')
  const previousMonth = priorMonth(month)
  const isPartialMonth = month === todayDate.slice(0, 7)
  const isFutureMonth = month > todayDate.slice(0, 7)
  const currentEnd = isFutureMonth ? 0 : isPartialMonth ? Number(todayDate.slice(8, 10)) : daysInMonth(month)
  const previousEnd = isPartialMonth ? Math.min(currentEnd, daysInMonth(previousMonth)) : daysInMonth(previousMonth)
  const groups = caseBasisGroupsFor(leads)
  const company = partnerName ? canonicalPartnerName(partnerName) : undefined
  const visible = (group: typeof groups[number]) => company === undefined || group.members.some(member => canonicalPartnerName(member.partnerName) === company)
  const monthGroups = (periodMonth: string, endDay: number) => groups.filter(group => {
    const date = dateOnly(group.registeredAt)
    return date.startsWith(`${periodMonth}-`) && Number(date.slice(8, 10)) <= endDay
  })
  const periodFor = (periodMonth: string, endDay: number) => {
    const included = monthGroups(periodMonth, endDay)
    // Keep every original member, even a later-month or foreign-company member.
    // Filtering rows individually would re-elect a basis and double-count a case.
    const ids = new Set(included.flatMap(group => group.members.map(member => member.id)))
    const periodLeads = leads.filter(lead => ids.has(lead.id))
    const summary = buildExecutiveMetrics(periodLeads, periodMonth, todayDate, partnerName).current
    const operational = getExecutiveMonthCaseLeads(periodLeads, periodMonth, partnerName)
    const channelCounts = new Map(partnerAppointmentTypes.map(method => [method, operational.filter(lead => lead.appointmentType === method).length]))
    const period: MonthlyReportPeriod = {
      month: periodMonth, endDay,
      throughDate: endDay ? `${periodMonth}-${String(endDay).padStart(2, '0')}` : null,
      cases: summary.cases,
      visited: operational.filter(lead => lead.visitState === '방문' || lead.visitState === '구매완료').length,
      completed: summary.completed, active: summary.active, closed: summary.closed, canceled: summary.canceled,
      sales: executiveTotalSalesFor(summary),
      purchaseRate: summary.cases ? summary.completed / summary.cases * 100 : null,
      basisRequiredCount: summary.basisRequiredCount,
      unclassifiedCases: summary.cases - [...channelCounts.values()].reduce((total, count) => total + count, 0),
    }
    return { period, channelCounts, groups: included.filter(visible) }
  }
  const current = periodFor(month, currentEnd)
  // Missing entire prior-month source data is unknown, rather than a fabricated zero.
  // With a known prior cohort, a partner scope or day cutoff can truthfully be zero.
  const hasPriorData = !isFutureMonth && monthGroups(previousMonth, daysInMonth(previousMonth)).length > 0
  const previous = hasPriorData ? periodFor(previousMonth, previousEnd) : null
  const previousFull = hasPriorData ? previousEnd === daysInMonth(previousMonth) ? previous : periodFor(previousMonth, daysInMonth(previousMonth)) : null
  const daily = (items: typeof groups) => {
    const counts = new Map<number, number>()
    for (const group of items) {
      const day = Number(dateOnly(group.registeredAt).slice(8, 10))
      counts.set(day, (counts.get(day) || 0) + 1)
    }
    return counts
  }
  const currentDaily = daily(current.groups)
  const previousDaily = daily(previous?.groups || [])
  let currentTotal = 0
  let previousTotal = 0
  const cumulative = Array.from({ length: Math.max(currentEnd, previous?.period.endDay || 0) }, (_, index) => {
    const day = index + 1
    currentTotal += currentDaily.get(day) || 0
    previousTotal += previousDaily.get(day) || 0
    return { day, current: day <= currentEnd ? currentTotal : null, previous: previous && day <= previous.period.endDay ? previousTotal : null }
  })
  const changes = Object.fromEntries((['cases', 'visited', 'completed', 'purchaseRate', 'sales', 'active', 'closed', 'canceled'] as const).map(key => {
    const change = changeFor(current.period[key], previous?.period[key] ?? null)
    // A rate difference is percentage points, not percentage growth.
    return [key, key === 'purchaseRate' ? { ...change, percent: null } : change]
  })) as MonthlyReport['changes']
  const remainingDays = isPartialMonth ? daysInMonth(month) - currentEnd : 0
  const remaining = Math.max(0, (previousFull?.period.cases || 0) - current.period.cases)
  return {
    month, previousMonth, today: todayDate, isPartialMonth, isFutureMonth,
    current: current.period, previous: previous?.period || null, previousFull: previousFull?.period || null,
    channels: partnerAppointmentTypes.map(method => {
      const count = current.channelCounts.get(method) || 0
      const previousCount = previous ? previous.channelCounts.get(method) || 0 : null
      const change = changeFor(count, previousCount)
      return { method, label: partnerAppointmentLabel(method), current: count, previous: previousCount,
        previousFull: previousFull ? previousFull.channelCounts.get(method) || 0 : null, change: change.difference, changeRate: change.percent }
    }),
    cumulative, changes,
    intakeTarget: !isFutureMonth && previousFull ? { baseline: previousFull.period.cases, remaining, remainingDays,
      requiredDaily: remainingDays > 0 ? remaining / remainingDays : null } : null,
  }
}