import { useId } from 'react'
import { ArrowUpRight } from 'lucide-react'
import { buildMonthlyReport } from '../lib/monthlyReport'
import './MonthlyReport.css'

type Report = ReturnType<typeof buildMonthlyReport>
export type MonthlyReportQueue = 'unassigned' | 'overdue' | 'stale'
type Change = { difference: number | null; percent: number | null }
const number = (value: number) => value.toLocaleString('ko-KR', { maximumFractionDigits: 1 })
const won = (value: number) => Math.round(value).toLocaleString('ko-KR') + '원'
const monthText = (value: string) => value.slice(0, 4) + '년 ' + Number(value.slice(5)) + '월'
const rangeText = (month: string, day: number) => Number(month.slice(5)) + '/1~' + day
const signed = (value: number) => (value > 0 ? '+' : value < 0 ? '−' : '') + number(Math.abs(value))
const compactMoney = (value: number) => Math.abs(value) >= 100_000_000
  ? (value / 100_000_000).toLocaleString('ko-KR', { maximumFractionDigits: 2 }) + '억'
  : Math.abs(value) >= 10_000 ? number(Math.round(value / 10_000)) + '만' : number(value)
const changeTone = (value: number | null) => value === null || value === 0 ? 'neutral' : value > 0 ? 'up' : 'down'

const periodLabelsFor = (report: Report) => {
  const currentMonth = Number(report.month.slice(5))+'월'
  const previousMonth = (report.month.slice(0, 4) !== report.previousMonth.slice(0, 4) ? report.previousMonth.slice(0, 4)+'년 ' : '')+Number(report.previousMonth.slice(5))+'월'
  return {
    current: report.isPartialMonth ? '당월 ('+currentMonth+')' : currentMonth,
    previous: report.isPartialMonth ? '전월 ('+previousMonth+')' : previousMonth,
    comparison: report.isPartialMonth ? '전월 동일기간' : previousMonth,
    currentMonth,
  }
}

export function MonthlyReport({ report, partnerLabel, actions, selectedQueue, onSelectQueue }: {
  report: Report
  partnerLabel: string
  actions: { unassigned: number; overdue: number; stale: number; unique: number }
  selectedQueue: MonthlyReportQueue | 'closed' | 'canceled' | null
  onSelectQueue: (queue: MonthlyReportQueue | null) => void
}) {
  const { current, previous, changes } = report
  const labels = periodLabelsFor(report)
  const previousLabel = labels.comparison
  const pendingSales = current.basisRequiredCount > 0 && current.sales === 0
  const rows: { label: string; current: number | null; previous: number | null; unit: string; change: Change; money?: boolean }[] = [
    { label: '관리중', current: current.active, previous: previous?.active ?? null, unit: '건', change: changes.active },
    { label: '구매완료', current: current.completed, previous: previous?.completed ?? null, unit: '건', change: changes.completed },
    { label: '구매율', current: current.purchaseRate, previous: previous?.purchaseRate ?? null, unit: '%', change: changes.purchaseRate },
    { label: '상담종료', current: current.closed, previous: previous?.closed ?? null, unit: '건', change: changes.closed },
    { label: '취소', current: current.canceled, previous: previous?.canceled ?? null, unit: '건', change: changes.canceled },
    { label: '총판매금액', current: pendingSales ? null : current.sales, previous: previous && !(previous.basisRequiredCount > 0 && previous.sales === 0) ? previous.sales : null, unit: '원', change: changes.sales, money: true },
  ]
  const formatCell = (value: number | null, unit: string) => value === null ? '—' : number(value) + unit
  const target = report.intakeTarget
  const channelTotal = report.channels.reduce((total, channel) => total + channel.current, 0)
  const previousChannelTotal = previous ? report.channels.reduce((total, channel) => total + (channel.previous ?? 0), 0) : null
  return <section className="monthly-report" aria-label="월별 상세 보고서">
    <header className="monthly-report-header">
      <div><span className="monthly-report-brand">D5 PARTNER DESK</span><h3>제휴 접수·구매 현황</h3><p>{partnerLabel} · 접수일 기준 · 현재 상태</p></div>
      <div className="monthly-report-period"><strong>{monthText(report.month)}</strong><span>{report.isFutureMonth ? '접수 기간 전' : rangeText(report.month, current.endDay)}{previous ? ' · ' + previousLabel + ' 비교' : ''}</span></div>
    </header>
    <div className="monthly-report-kpis">
      <ReportKpi label="접수" value={number(current.cases)} unit="건" previous={previous?.cases ?? null} change={changes.cases} previousLabel={previousLabel} accent/>
      <ReportKpi label="방문 기록" value={number(current.visited)} unit="건" previous={previous?.visited ?? null} change={changes.visited} previousLabel={previousLabel}/>
      <ReportKpi label="구매율" value={current.purchaseRate === null ? '—' : number(current.purchaseRate)} unit={current.purchaseRate === null ? '' : '%'} previous={previous?.purchaseRate ?? null} change={changes.purchaseRate} previousLabel={previousLabel} rate note="구매완료 ÷ 접수" previousMissingLabel={previous ? '전월 접수 없음' : '전월 자료 없음'}/>
      <ReportKpi label="총판매금액" value={pendingSales ? '기준 확인 필요' : compactMoney(current.sales)} unit={pendingSales ? '' : '원'} previous={previous && !(previous.basisRequiredCount > 0 && previous.sales === 0) ? previous.sales : null} change={pendingSales ? { difference: null, percent: null } : changes.sales} previousLabel={previousLabel} money previousMissingLabel={previous ? '전월 기준 확인 필요' : '전월 자료 없음'} title={pendingSales ? '기준 고객 선택 필요' : won(current.sales)}/>
    </div>
    <div className="monthly-report-columns">
      <div className="monthly-report-column">
        <section className="monthly-report-block" aria-label="접수 경로 비교">
          <div className="monthly-report-section-heading"><h4>접수 경로</h4><span>{previousLabel} 비교 · 건</span></div>
          <table className="monthly-report-table monthly-report-channels"><thead><tr><th scope="col">경로</th><th scope="col">{labels.previous}</th><th scope="col">{labels.current}</th><th scope="col">증감</th><th scope="col">증감률</th></tr></thead>
            <tbody>{report.channels.map(channel => <tr key={channel.method}><th scope="row">{channel.label}</th><td>{channel.previous === null ? '—' : number(channel.previous)}</td><td className="monthly-report-emphasis">{number(channel.current)}</td><td data-tone={changeTone(channel.change)}>{channel.change === null ? '—' : signed(channel.change)}</td><td data-tone={changeTone(channel.changeRate)}>{channel.changeRate === null ? '—' : signed(channel.changeRate) + '%'}</td></tr>)}</tbody>
            <tfoot><tr><th scope="row">경로 합계</th><td>{previousChannelTotal === null ? '—' : number(previousChannelTotal)}</td><td>{number(channelTotal)}</td><td data-tone={changeTone(previousChannelTotal === null ? null : channelTotal - previousChannelTotal)}>{previousChannelTotal === null ? '—' : signed(channelTotal - previousChannelTotal)}</td><td>{previousChannelTotal ? signed((channelTotal - previousChannelTotal) / previousChannelTotal * 100) + '%' : '—'}</td></tr></tfoot>
          </table>
          {current.unclassifiedCases || previous?.unclassifiedCases ? <p className="monthly-report-small-note">경로 미분류 {current.unclassifiedCases}건{previous?.unclassifiedCases ? ' · 전월 ' + previous.unclassifiedCases + '건' : ''}</p> : null}
        </section>
        <CumulativeChart report={report}/>
      </div>
      <div className="monthly-report-column">
        <section className="monthly-report-block" aria-label="접수 고객 현황 비교">
          <div className="monthly-report-section-heading"><h4>접수 고객 현황</h4><span>{labels.currentMonth} 접수 고객의 현재 상태</span></div>
          <table className="monthly-report-table monthly-report-outcomes"><thead><tr><th scope="col">지표</th><th scope="col">{labels.previous}</th><th scope="col">{labels.current}</th><th scope="col">증감</th></tr></thead><tbody>{rows.map(row => <tr key={row.label}><th scope="row">{row.label}</th><td>{row.money ? row.previous === null ? '—' : won(row.previous) : formatCell(row.previous, row.unit)}</td><td className="monthly-report-emphasis">{row.money ? row.current === null ? '기준 확인 필요' : won(row.current) : formatCell(row.current, row.unit)}</td><td data-tone={changeTone(row.change.difference)}>{row.current === null || row.previous === null || row.change.difference === null ? '—' : row.money ? row.change.percent === null ? '—' : signed(row.change.percent) + '%' : signed(row.change.difference) + (row.unit === '%' ? '%p' : row.unit)}</td></tr>)}</tbody></table>
          {current.basisRequiredCount ? <p className="monthly-report-small-note">금액 기준 확인 필요 {current.basisRequiredCount}건</p> : null}
        </section>
        <section className="monthly-report-target" aria-label={labels.previous+' 접수 마감 비교'}>
          <h4>{labels.previous} 접수 마감 대비</h4>
          {target ? <><strong>{target.remaining > 0 ? number(target.remaining) + '건 ' + (report.isPartialMonth ? '남음' : '부족') : current.cases === target.baseline ? '동일한 접수 건수' : number(current.cases - target.baseline) + '건 초과'}</strong>
            <p>{report.isPartialMonth && target.remaining > 0 && target.remainingDays > 0 ? '남은 ' + target.remainingDays + '일 · 하루 평균 ' + number(target.requiredDaily ?? 0) + '건 필요' : labels.previous+' '+number(target.baseline)+'건 · '+labels.current+' '+number(current.cases)+'건'}</p>
            {report.isPartialMonth ? <span>전월 전체 {number(target.baseline)}건 기준</span> : null}</> : <p>{report.isFutureMonth ? '접수 기간 전' : '전월 접수 자료 없음'}</p>}
        </section>
      </div>
    </div>
    <div className="monthly-report-priority"><div><strong>우선 확인</strong><span>{actions.unique ? number(actions.unique) + '명' : '확인할 고객 없음'}</span></div><div className="monthly-report-priority-actions">{([
      ['unassigned', '미배정', actions.unassigned], ['overdue', '방문일 경과', actions.overdue], ['stale', '관리 공백', actions.stale],
    ] as const).map(([key, label, count]) => <button type="button" key={key} aria-pressed={selectedQueue === key} onClick={() => onSelectQueue(selectedQueue === key ? null : key)}>{label} <b>{number(count)}명</b><ArrowUpRight size={13} aria-hidden="true"/></button>)}</div></div>
  </section>
}

function ReportKpi({ label, value, unit, previous, change, previousLabel, rate = false, money = false, accent = false, note, title, previousMissingLabel = '전월 자료 없음' }: {
  label: string; value: string; unit: string; previous: number | null; change: Change; previousLabel: string; rate?: boolean; money?: boolean; accent?: boolean; note?: string; title?: string; previousMissingLabel?: string
}) {
  const previousText = previous === null ? previousMissingLabel : previousLabel + ' ' + (money ? won(previous) : number(previous) + (rate ? '%' : unit))
  const difference = previous === null || change.difference === null ? '' : ' / ' + (rate ? signed(change.difference) + '%p' : change.percent === null ? signed(change.difference) + unit : signed(change.percent) + '%')
  return <article className={'monthly-report-kpi' + (accent ? ' monthly-report-kpi-accent' : '')}><h4>{label}{note ? <small>{note}</small> : null}</h4><strong title={title} aria-label={title}>{value}<small>{unit}</small></strong><p data-tone={changeTone(change.difference)} title={previousText + difference}>{previousText}{difference}</p></article>
}

function CumulativeChart({ report }: { report: Report }) {
  const labels = periodLabelsFor(report)
  const titleId = useId()
  const descId = useId()
  const values = report.cumulative
  const max = Math.max(2, ...values.flatMap(point => [point.current ?? 0, point.previous ?? 0]))
  const top = Math.ceil(max / 2) * 2
  const width = 520, height = 174, left = 34, right = 18, chartTop = 16, bottom = 30
  const x = (day: number) => left + (day - 1) / Math.max(1, values.length - 1) * (width - left - right)
  const y = (count: number) => height - bottom - count / top * (height - bottom - chartTop)
  const points = (key: 'current' | 'previous') => values.filter(point => point[key] !== null).map(point => x(point.day).toFixed(1) + ',' + y(point[key] ?? 0).toFixed(1)).join(' ')
  const ticks = values.length ? [...new Set([1, Math.ceil(values.length / 4), Math.ceil(values.length / 2), Math.ceil(values.length * 3 / 4), values.length])] : []
  const lastCurrent = values.filter(point => point.current !== null).at(-1)
  const lastPrevious = values.filter(point => point.previous !== null).at(-1)
  return <section className="monthly-report-chart" aria-label="일별 접수 누계">
    <div className="monthly-report-section-heading"><h4>접수 누계</h4><div className="monthly-report-legend"><span data-series="previous">{labels.previous}</span><span data-series="current">{labels.current}</span></div></div>
    <svg viewBox={'0 0 ' + width + ' ' + height} role="img" aria-labelledby={titleId + ' ' + descId}>
      <title id={titleId}>일별 누적 접수 비교</title><desc id={descId}>{labels.current} {report.current.cases}건{report.previous ? ', ' + labels.previous + ' 비교기간 ' + report.previous.cases + '건' : ', 전월 자료 없음'}. 접수일 기준입니다.</desc>
      {[0, top / 2, top].map(value => <g key={value}><line x1={left} x2={width - right} y1={y(value)} y2={y(value)} className="monthly-report-chart-grid"/><text x={left - 8} y={y(value) + 4} textAnchor="end">{number(value)}</text></g>)}
      {ticks.map(day => <text key={day} x={x(day)} y={height - 6} textAnchor="middle">{day}일</text>)}
      {report.previous ? <polyline points={points('previous')} className="monthly-report-line-previous"/> : null}
      <polyline points={points('current')} className="monthly-report-line-current"/>
      {lastPrevious && report.previous ? <circle cx={x(lastPrevious.day)} cy={y(lastPrevious.previous ?? 0)} r="3" className="monthly-report-dot-previous"/> : null}
      {lastCurrent ? <circle cx={x(lastCurrent.day)} cy={y(lastCurrent.current ?? 0)} r="3" className="monthly-report-dot-current"/> : null}
    </svg>
    {!report.previous ? <p className="monthly-report-small-note">{report.isFutureMonth ? '접수 기간 전' : '전월 접수 자료 없음'}</p> : null}
  </section>
}
