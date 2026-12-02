import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ClipboardPaste, FileSpreadsheet, NotebookPen, Repeat2, X } from 'lucide-react'
import type { User } from 'firebase/auth'
import type { DataPasteInput } from '../lib/dataPasteTypes'
import { applyRawPaste, previewRawPaste, RawPasteRequestError, type RawPasteApplied, type RawPastePreview } from '../lib/rawPasteClient'
import './RawPasteImportDialog.css'

const dispositionLabel: Record<string, string> = { update: '반영 예정', unchanged: '변경 없음', held: '확인 필요', unmatched: '연결 고객 없음', 'out-of-scope': '담당 외' }
const dispositionOrder: Record<string, number> = { update: 0, held: 1, unchanged: 2, unmatched: 3, 'out-of-scope': 4 }
const sourceKinds = [
  { kind: 'lumpSum', label: '판매주문 상세현황', icon: FileSpreadsheet },
  { kind: 'subscription', label: '가전구독/서비스구독 주문조회', icon: Repeat2 },
  { kind: 'appointments', label: '약속사항 관리', icon: NotebookPen },
] as const
const periodLabel = (period?: string) => period ? period.replace(/^(\d{4})-(\d{2})$/, (_, year, month) => year + '년 ' + Number(month) + '월') : ''
const amountLabel = (value?: number) => typeof value === 'number' ? `${value.toLocaleString('ko-KR')}원` : '—'

export function RawPasteImportDialog({ user, assertSession, onClose, onApplied }: {
  user: User
  assertSession: () => void
  onClose: () => void
  onApplied: (result: RawPasteApplied) => void
}) {
  const [input, setInput] = useState<DataPasteInput>({ kind: 'lumpSum', period: '', text: '', scope: 'detected-month' })
  const [preview, setPreview] = useState<RawPastePreview | null>(null)
  const [busy, setBusy] = useState<'preview' | 'apply' | null>(null)
  const [error, setError] = useState('')
  const [result, setResult] = useState<RawPasteApplied | null>(null)
  const [showAll, setShowAll] = useState(false)
  const dialog = useRef<HTMLElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const request = useRef<AbortController | null>(null)
  const mounted = useRef(true)
  const isApplying = useRef(false)
  isApplying.current = busy === 'apply'

  useEffect(() => {
    mounted.current = true
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeButton.current?.focus()
    const keyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault(); event.stopPropagation()
        if (!isApplying.current) onClose()
        return
      }
      if (event.key !== 'Tab') return
      const controls = Array.from(dialog.current?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href]') ?? [])
        .filter(control => control.tabIndex >= 0 && control.getClientRects().length > 0)
      const first = controls[0], last = controls.at(-1)
      if (!first) { event.preventDefault(); dialog.current?.focus(); return }
      if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.current)) { event.preventDefault(); last?.focus() }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', keyDown, true)
    return () => {
      mounted.current = false
      request.current?.abort()
      document.body.style.overflow = overflow
      document.removeEventListener('keydown', keyDown, true)
      if (opener?.isConnected) opener.focus()
    }
  }, [onClose])

  const change = (next: Partial<DataPasteInput>) => {
    setInput(previous => ({ ...previous, ...next }))
    setPreview(null); setError(''); setShowAll(false)
  }
  const selectKind = (index: number) => {
    const kind = sourceKinds[index].kind
    change({ kind })
    document.getElementById('raw-paste-tab-' + kind)?.focus()
  }
  const run = async (operation: 'preview' | 'apply') => {
    if (busy || operation === 'apply' && (!preview?.plan.summary.ready || !preview.plan.summary.updated)) return
    setBusy(operation); setError('')
    const controller = new AbortController()
    request.current = controller
    const timer = window.setTimeout(() => controller.abort(), 55_000)
    try {
      if (new TextEncoder().encode(JSON.stringify(input)).length > 3_900_000) throw new Error('붙여넣은 자료가 너무 큽니다. 엑셀에서 필요한 자료 열을 선택해 다시 복사해주세요.')
      if (operation === 'preview') {
        const next = await previewRawPaste(user, input, assertSession, controller.signal)
        if (mounted.current) { setPreview(next); setShowAll(false) }
      } else if (preview) {
        const applied = await applyRawPaste(user, input, preview, assertSession, controller.signal)
        if (mounted.current) {
          setInput(previous => ({ ...previous, text: '' })); setPreview(null); setResult(applied)
          onApplied(applied)
        }
      }
    } catch (caught) {
      if (!mounted.current) return
      setError(caught instanceof Error && caught.name !== 'AbortError' ? caught.message : '응답이 지연되고 있습니다. 다시 내용을 확인해주세요.')
      if (operation === 'apply') setPreview(null)
      if (caught instanceof RawPasteRequestError && caught.status === 401) setInput(previous => ({ ...previous, text: '' }))
    } finally {
      window.clearTimeout(timer)
      if (mounted.current) setBusy(null)
      if (request.current === controller) request.current = null
    }
  }
  const isAppointments = input.kind === 'appointments'
  const summary = preview?.plan.summary
  const errors = preview?.plan.issues.filter(issue => issue.severity === 'error') ?? []
  const warnings = preview?.plan.issues.filter(issue => issue.severity !== 'error') ?? []
  const rows = [...(preview?.plan.rows ?? [])].sort((left, right) => dispositionOrder[left.disposition] - dispositionOrder[right.disposition])
  const visibleRows = showAll ? rows : rows.slice(0, 30)
  const ready = Boolean(summary?.ready && summary.updated > 0)

  const modal = <div className="raw-paste-overlay">
    <button type="button" className="raw-paste-scrim" tabIndex={-1} aria-label="자료 업데이트 닫기" disabled={busy === 'apply'} onClick={onClose}/>
    <section ref={dialog} className="raw-paste-dialog" role="dialog" aria-modal="true" aria-labelledby="raw-paste-title" tabIndex={-1} aria-busy={Boolean(busy)}>
      <header><div><ClipboardPaste size={20}/><h2 id="raw-paste-title">자료 업데이트</h2></div><button ref={closeButton} type="button" aria-label="닫기" disabled={busy === 'apply'} onClick={onClose}><X size={20}/></button></header>
      <div className="raw-paste-body">
        {result ? <div className="raw-paste-success" role="status"><Check size={26}/><h3>{result.alreadyApplied ? '이미 반영된 자료입니다.' : `${result.changedCount}건을 반영했습니다.`}</h3><p>고객 목록과 업체 예상 수수료에 적용됩니다.</p><button type="button" className="btn secondary" onClick={() => setResult(null)}>다른 자료 업데이트</button></div> : <>
          <p className="raw-paste-intro">엑셀에서 제목 행까지 복사해 붙여넣으세요.</p>
          <div className="raw-paste-source-tabs" role="tablist" aria-label="자료 종류">
            {sourceKinds.map(({ kind, label, icon: Icon }, index) => <button key={kind} id={'raw-paste-tab-' + kind} type="button" role="tab" aria-selected={input.kind === kind} aria-controls="raw-paste-input-panel" tabIndex={input.kind === kind ? 0 : -1} disabled={Boolean(busy)} onClick={() => change({ kind })} onKeyDown={event => {
              const next = event.key === 'ArrowRight' ? (index + 1) % sourceKinds.length : event.key === 'ArrowLeft' ? (index + sourceKinds.length - 1) % sourceKinds.length : event.key === 'Home' ? 0 : event.key === 'End' ? sourceKinds.length - 1 : null
              if (next !== null) { event.preventDefault(); selectKind(next) }
            }}><Icon size={21}/><span>{label}</span></button>)}
          </div>
          <div id="raw-paste-input-panel" role="tabpanel" aria-labelledby={'raw-paste-tab-' + input.kind}>
            <label className="raw-paste-text-label" htmlFor="raw-paste-text">엑셀 붙여넣기<textarea id="raw-paste-text" aria-label="엑셀 붙여넣기" autoComplete="off" spellCheck={false} value={input.text} disabled={Boolean(busy)} onChange={event => change({ text: event.target.value })} placeholder="엑셀 내용을 여기에 붙여넣으세요 (Ctrl+V)" rows={7}/></label>
            <div className="raw-paste-input-footer"><span>자료의 날짜로 대상 월을 자동 확인합니다.</span><small>수기금액·메모 유지</small></div>
          </div>
          {preview ? <section className="raw-paste-preview" aria-label="반영 미리보기">
            {summary?.detectedPeriod ? <div className="raw-paste-detected-period"><strong>{periodLabel(summary.detectedPeriod)}</strong><span>{isAppointments ? '접수 자료' : '판매 자료'}</span></div> : null}
            <div className="raw-paste-counts" role="status"><strong>반영 {summary?.updated ?? 0}건</strong>{isAppointments ? <span>신규 {summary?.newCount ?? 0}건</span> : null}<span>변경 없음 {summary?.unchanged ?? 0}건</span><span>확인 필요 {summary?.held ?? 0}건</span>{isAppointments ? summary?.excluded ? <span>다른 유형 {summary.excluded}건 제외</span> : null : <span>미연결 {summary?.unmatched ?? 0}건</span>}{summary?.outOfScope ? <span>담당 외 {summary.outOfScope}건 제외</span> : null}</div>
            {errors.length ? <ul className="raw-paste-issues">{errors.slice(0, 12).map((issue, index) => <li key={index} className="error">{issue.rowNumber ? `${issue.rowNumber}행 · ` : ''}{issue.message}</li>)}{errors.length > 12 ? <li>외 {errors.length - 12}건 — 원본을 확인해주세요.</li> : null}</ul> : null}
            {warnings.length ? <details className="raw-paste-warnings"><summary>원본 참고 항목 {warnings.length}건</summary><ul>{warnings.slice(0, 30).map((issue, index) => <li key={index}>{issue.rowNumber ? `${issue.rowNumber}행 · ` : ''}{issue.message}</li>)}{warnings.length > 30 ? <li>외 {warnings.length - 30}건</li> : null}</ul></details> : null}
            {rows.length ? <><div className="raw-paste-table-scroll"><table><thead><tr><th>고객 / 업체</th><th>{isAppointments ? '접수일' : '기존 전산금액'}</th><th>{isAppointments ? '방문예정일' : '붙여넣은 금액'}</th><th>확인 결과</th></tr></thead><tbody>{visibleRows.map((row, index) => <tr key={`${row.leadId ?? ''}:${index}`}><td><strong>{row.customerName} / {row.phoneLast4}</strong>{row.partnerName ? <small>{row.partnerName}</small> : null}{isAppointments && row.appointmentType ? <small>{row.appointmentType === '상담예약(이업종)' ? '상담예약 (이업종)' : row.appointmentType}</small> : null}</td><td>{isAppointments ? row.registeredAt?.replaceAll('-', '.') ?? '—' : amountLabel(row.previousAmount)}</td><td>{isAppointments ? row.visitScheduledDate?.replaceAll('-', '.') ?? '—' : amountLabel(row.newAmount)}</td><td><span className={`raw-paste-disposition ${row.disposition}`}>{row.disposition === 'update' && row.action === 'create' ? '신규 등록' : dispositionLabel[row.disposition] ?? '확인 필요'}</span>{row.reason ? <small>{row.reason}</small> : null}</td></tr>)}</tbody></table></div>{rows.length > 30 ? <button type="button" className="raw-paste-more" onClick={() => setShowAll(value => !value)}>{showAll ? '접기' : `전체 ${rows.length}건 보기`}</button> : null}</> : null}
            {!summary?.errorCount && !summary?.updated ? <p className="raw-paste-nochange">반영 가능한 변경이 없습니다.</p> : null}
          </section> : null}
        </>}
        {error ? <p className="raw-paste-error" role="alert">{error}</p> : null}
      </div>
      <footer><button type="button" className="btn secondary" disabled={busy === 'apply'} onClick={onClose}>{result ? '닫기' : '취소'}</button>{!result ? <><button type="button" className="btn secondary" disabled={Boolean(busy) || !input.text.trim()} onClick={() => void run('preview')}>{busy === 'preview' ? '확인 중…' : '내용 확인'}</button>{preview ? <button type="button" className="btn primary" disabled={Boolean(busy) || !ready} onClick={() => void run('apply')}>{busy === 'apply' ? '반영 중…' : `${summary?.updated ?? 0}건 반영`}</button> : null}</> : null}</footer>
    </section>
  </div>
  return typeof document === 'undefined' ? modal : createPortal(modal, document.body)
}
