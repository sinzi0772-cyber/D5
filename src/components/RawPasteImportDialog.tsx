import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ClipboardPaste, FileSpreadsheet, NotebookPen, Repeat2, Undo2, X } from 'lucide-react'
import type { User } from 'firebase/auth'
import type { DataPasteInput } from '../lib/dataPasteTypes'
import { applyRawPaste, checkRawPaste, previewRawPaste, undoRawPaste, RawPasteRequestError, type RawPasteApplied, type RawPasteLastImport, type RawPastePreview, type RawPasteUndone } from '../lib/rawPasteClient'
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

export function RawPasteImportDialog({ user, assertSession, onClose, onApplied, onReverted }: {
  user: User
  assertSession: () => void
  onClose: () => void
  onApplied: (result: RawPasteApplied) => void
  onReverted: (result: RawPasteUndone) => void
}) {
  const [input, setInput] = useState<DataPasteInput>({ kind: 'lumpSum', period: '', text: '', scope: 'detected-month' })
  const [preview, setPreview] = useState<RawPastePreview | null>(null)
  const [busy, setBusy] = useState<'preview' | 'apply' | 'undo' | null>(null)
  const [error, setError] = useState('')
  const [result, setResult] = useState<{ mode: 'saved' | 'undone'; count: number; repeat: boolean } | null>(null)
  const [lastImport, setLastImport] = useState<RawPasteLastImport | null>(null)
  const [undoConfirm, setUndoConfirm] = useState(false)
  const [reviewNonce, setReviewNonce] = useState(0)
  const [historyNonce, setHistoryNonce] = useState(0)
  const [historyError, setHistoryError] = useState('')
  const [showAll, setShowAll] = useState(false)
  const dialog = useRef<HTMLElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const request = useRef<AbortController | null>(null)
  const mounted = useRef(true)
  const isApplying = useRef(false)
  const reviewedInput = useRef('')
  const latestSessionCheck = useRef(assertSession)
  latestSessionCheck.current = assertSession
  const latestUndoState = useRef({ lastImport, undoConfirm })
  latestUndoState.current = { lastImport, undoConfirm }
  const isMutating = busy === 'apply' || busy === 'undo'
  const confirmButton = useRef<HTMLButtonElement>(null)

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

  useEffect(() => {
    const controller = new AbortController()
    const timer = window.setTimeout(() => controller.abort(), 20_000)
    let active = true
    void checkRawPaste(user, () => latestSessionCheck.current(), controller.signal)
      .then(last => { if (active) {
        if (latestUndoState.current.undoConfirm && latestUndoState.current.lastImport?.importId !== last?.importId) {
          setUndoConfirm(false); setError('최근 저장 내역이 변경되었습니다. 원복 대상을 다시 확인해주세요.')
        }
        setLastImport(last); setHistoryError('')
      } })
      .catch(() => { if (active) setHistoryError('최근 저장 내역을 불러오지 못했습니다.') })
      .finally(() => window.clearTimeout(timer))
    return () => { active = false; controller.abort(); window.clearTimeout(timer) }
  }, [user.uid, historyNonce])

  useEffect(() => { if (undoConfirm) confirmButton.current?.focus() }, [undoConfirm])

  useEffect(() => {
    if (result || undoConfirm || !input.text.trim()) return
    const controller = new AbortController()
    let active = true
    let deadline: number | undefined
    setPreview(null); reviewedInput.current = ''; setBusy('preview'); setError('')
    request.current = controller
    const timer = window.setTimeout(() => {
      deadline = window.setTimeout(() => controller.abort(), 55_000)
      void (async () => {
        try {
          if (new TextEncoder().encode(JSON.stringify(input)).length > 3_900_000) throw new Error('붙여넣은 자료가 너무 큽니다. 필요한 자료 열을 선택해 다시 복사해주세요.')
          const next = await previewRawPaste(user, input, () => latestSessionCheck.current(), controller.signal)
          if (active) { reviewedInput.current = JSON.stringify(input); setPreview(next); setShowAll(false) }
        } catch (caught) {
          if (!active) return
          setError(caught instanceof Error && caught.name !== 'AbortError' ? caught.message : '검토가 지연되고 있습니다. 다시 검토해주세요.')
          if (caught instanceof RawPasteRequestError && caught.status === 401) setInput(previous => ({ ...previous, text: '' }))
        } finally {
          if (deadline !== undefined) window.clearTimeout(deadline)
          if (active) setBusy(current => current === 'preview' ? null : current)
          if (request.current === controller) request.current = null
        }
      })()
    }, 650)
    return () => {
      active = false; controller.abort(); window.clearTimeout(timer)
      if (deadline !== undefined) window.clearTimeout(deadline)
      if (request.current === controller) request.current = null
      setBusy(current => current === 'preview' ? null : current)
    }
  }, [input, reviewNonce, result, undoConfirm, user.uid])

  const change = (next: Partial<DataPasteInput>) => {
    if (isApplying.current) return
    request.current?.abort()
    reviewedInput.current = ''
    setInput(previous => ({ ...previous, ...next }))
    setPreview(null); setError(''); setShowAll(false)
  }
  const selectKind = (index: number) => {
    const kind = sourceKinds[index].kind
    change({ kind })
    document.getElementById('raw-paste-tab-' + kind)?.focus()
  }
  const run = async (operation: 'apply' | 'undo') => {
    if (isApplying.current) return
    if (operation === 'apply' && (!preview?.plan.summary.ready || !preview.plan.summary.updated || reviewedInput.current !== JSON.stringify(input))) return
    if (operation === 'undo' && (!lastImport?.canUndo || !undoConfirm)) return
    isApplying.current = true
    setBusy(operation); setError('')
    const controller = new AbortController()
    request.current = controller
    const timer = window.setTimeout(() => controller.abort(), 55_000)
    try {
      if (operation === 'apply' && preview) {
        const applied = await applyRawPaste(user, input, preview, () => latestSessionCheck.current(), controller.signal)
        if (!mounted.current) return
        const undone = Boolean(applied.alreadyUndone)
        setResult({ mode: undone ? 'undone' : 'saved', count: applied.changedCount, repeat: undone || Boolean(applied.alreadyApplied) })
        if (applied.importId) setLastImport({ importId: applied.importId, kind: input.kind, period: preview.plan.summary.detectedPeriod || input.period, changedCount: applied.changedCount, appliedAt: new Date().toISOString(), canUndo: Boolean(applied.canUndo) })
        setInput(previous => ({ ...previous, text: '' })); setPreview(null); reviewedInput.current = ''
        if (!undone) onApplied(applied)
        setHistoryNonce(value => value + 1)
      } else if (operation === 'undo' && lastImport) {
        const reverted = await undoRawPaste(user, lastImport.importId, () => latestSessionCheck.current(), controller.signal)
        if (!mounted.current) return
        setLastImport(previous => previous ? { ...previous, canUndo: false } : null)
        setResult({ mode: 'undone', count: reverted.restoredCount, repeat: reverted.alreadyUndone })
        setUndoConfirm(false); setPreview(null); reviewedInput.current = ''; setReviewNonce(value => value + 1)
        onReverted(reverted)
      }
    } catch (caught) {
      if (!mounted.current) return
      setError(caught instanceof Error && caught.name !== 'AbortError' ? caught.message : '응답이 지연되고 있습니다. 최근 저장 내역을 확인한 뒤 다시 시도해주세요.')
      if (operation === 'apply') { setPreview(null); reviewedInput.current = '' }
      setHistoryNonce(value => value + 1)
    } finally {
      window.clearTimeout(timer); isApplying.current = false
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
    <button type="button" className="raw-paste-scrim" tabIndex={-1} aria-label="자료 업데이트 닫기" disabled={isMutating} onClick={onClose}/>
    <section ref={dialog} className="raw-paste-dialog" role="dialog" aria-modal="true" aria-labelledby="raw-paste-title" tabIndex={-1} aria-busy={Boolean(busy)}>
      <header><div><ClipboardPaste size={20}/><h2 id="raw-paste-title">자료 업데이트</h2></div><button ref={closeButton} type="button" aria-label="닫기" disabled={isMutating} onClick={onClose}><X size={20}/></button></header>
      <div className="raw-paste-body">
        {undoConfirm && lastImport ? <section className="raw-paste-undo-confirm" aria-label="최근 저장 원복 확인"><Undo2 size={28}/><h3>최근 저장을 원복할까요?</h3><p><strong>{periodLabel(lastImport.period)} · {sourceKinds.find(source => source.kind === lastImport.kind)?.label}</strong></p><p>{lastImport.changedCount}건을 이번 저장 전 상태로 되돌립니다.</p><small>저장 후 수정되거나 연결된 고객이 있으면 원복을 중단합니다.</small></section> : result ? <div className="raw-paste-success" role="status"><Check size={26}/><h3>{result.mode === 'undone' ? result.repeat ? '이미 원복한 저장입니다.' : result.count + '건을 원복했습니다.' : result.repeat ? '이미 저장된 자료입니다.' : result.count + '건을 저장했습니다.'}</h3><p>{result.mode === 'undone' ? '고객 목록과 업체 화면을 저장 전 기준으로 갱신했습니다.' : '고객 목록과 업체 예상 수수료에 적용됐습니다.'}</p><button type="button" className="btn secondary" onClick={() => setResult(null)}>다른 자료 저장</button></div> : <>
          <p className="raw-paste-intro">엑셀에서 제목 행까지 복사해 붙여넣으세요.</p>
          <div className="raw-paste-source-tabs" role="tablist" aria-label="자료 종류">
            {sourceKinds.map(({ kind, label, icon: Icon }, index) => <button key={kind} id={'raw-paste-tab-' + kind} type="button" role="tab" aria-selected={input.kind === kind} aria-controls="raw-paste-input-panel" tabIndex={input.kind === kind ? 0 : -1} disabled={isMutating} onClick={() => change({ kind })} onKeyDown={event => {
              const next = event.key === 'ArrowRight' ? (index + 1) % sourceKinds.length : event.key === 'ArrowLeft' ? (index + sourceKinds.length - 1) % sourceKinds.length : event.key === 'Home' ? 0 : event.key === 'End' ? sourceKinds.length - 1 : null
              if (next !== null) { event.preventDefault(); selectKind(next) }
            }}><Icon size={21}/><span>{label}</span></button>)}
          </div>
          <div id="raw-paste-input-panel" role="tabpanel" aria-labelledby={'raw-paste-tab-' + input.kind}>
            <label className="raw-paste-text-label" htmlFor="raw-paste-text">엑셀 붙여넣기<textarea id="raw-paste-text" aria-label="엑셀 붙여넣기" autoComplete="off" spellCheck={false} value={input.text} disabled={isMutating} onChange={event => change({ text: event.target.value })} placeholder="엑셀 내용을 여기에 붙여넣으세요 (Ctrl+V)" rows={7}/></label>
            <div className="raw-paste-input-footer"><span role="status">{busy === 'preview' ? '기존 자료와 대조하는 중…' : '붙여넣으면 대상 월과 변경 내용을 자동으로 검토합니다.'}</span><small>수기금액·메모 유지</small></div>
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
        {!result && !undoConfirm && lastImport?.canUndo ? <p className="raw-paste-last-save">최근 저장 · {periodLabel(lastImport.period)} · {sourceKinds.find(source => source.kind === lastImport.kind)?.label} · {lastImport.changedCount}건</p> : null}
        {!lastImport && !historyError && !undoConfirm && !result ? <p className="raw-paste-last-save">새로 저장한 자료부터 원복할 수 있습니다.</p> : null}
        {historyError ? <p className="raw-paste-history-error">{historyError} <button type="button" disabled={isMutating} onClick={() => setHistoryNonce(value => value + 1)}>다시 불러오기</button></p> : null}
        {error ? <p className="raw-paste-error" role="alert">{error}{!isMutating && !undoConfirm ? <button type="button" className="raw-paste-retry" onClick={() => setReviewNonce(value => value + 1)}>다시 검토</button> : null}</p> : null}
      </div>
      <footer>
        <button type="button" className="btn secondary" disabled={isMutating} onClick={() => undoConfirm ? setUndoConfirm(false) : onClose()}>{undoConfirm ? '돌아가기' : '닫기'}</button>
        {undoConfirm ? <button ref={confirmButton} type="button" className="btn raw-paste-undo-button" disabled={isMutating || !lastImport?.canUndo} onClick={() => void run('undo')}><Undo2 size={15}/>{busy === 'undo' ? '원복 중…' : '원복 확정'}</button> : <>
          <button type="button" className="btn secondary" disabled={isMutating || !lastImport?.canUndo} title={lastImport?.canUndo ? '본인 계정의 최근 저장을 되돌립니다.' : '원복할 최근 저장이 없습니다.'} onClick={() => { setError(''); setUndoConfirm(true) }}><Undo2 size={15}/>원복하기</button>
          {!result ? <button type="button" className="btn primary" disabled={Boolean(busy) || !ready} onClick={() => void run('apply')}>{busy === 'apply' ? '저장 중…' : busy === 'preview' ? '검토 중…' : '저장하기'}</button> : null}
        </>}
      </footer>
    </section>
  </div>
  return typeof document === 'undefined' ? modal : createPortal(modal, document.body)
}
