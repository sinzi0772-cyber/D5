import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ClipboardPaste, FileSpreadsheet, NotebookPen, Repeat2, Undo2, X } from 'lucide-react'
import type { User } from 'firebase/auth'
import type { DataPasteInput, DataPasteRow } from '../lib/dataPasteTypes'
import { applyRawPaste, checkRawPaste, previewRawPaste, undoRawPaste, type RawPasteApplied, type RawPasteLastImport, type RawPastePreview, type RawPasteUndone } from '../lib/rawPasteClient'
import './RawPasteImportDialog.css'

const dispositionOrder: Record<string, number> = { update: 0, held: 1, unchanged: 2, unmatched: 3, 'out-of-scope': 4 }
const sourceKinds = [
  { kind: 'lumpSum', label: '판매주문 상세현황', icon: FileSpreadsheet },
  { kind: 'subscription', label: '가전구독/서비스구독 주문조회', icon: Repeat2 },
  { kind: 'appointments', label: '약속사항 관리', icon: NotebookPen },
] as const
const periodLabel = (period?: string) => period ? period.replace(/^(\d{4})-(\d{2})$/, (_, year, month) => year + '년 ' + Number(month) + '월') : ''
const amountLabel = (amount: number) => amount.toLocaleString('ko-KR') + '원'
const rowDetail = (row: DataPasteRow, kind: DataPasteInput['kind']) => {
  if (row.disposition === 'held') return row.reason || '고객 연결을 확인해주세요.'
  if (kind === 'appointments') return row.action === 'create' ? '신규 고객 등록' : '접수 정보 보완'
  if (row.newAmount === undefined) return '전산 내역 갱신'
  if (row.previousAmount === row.newAmount) return '금액 동일 ' + amountLabel(row.newAmount) + ' · 전산 내역 갱신'
  const label = kind === 'subscription' ? '구독 기준금액 ' : '판매금액 '
  return label + (row.previousAmount === undefined ? '기존 없음' : amountLabel(row.previousAmount)) + ' → ' + amountLabel(row.newAmount)
}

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
  const [errorKind, setErrorKind] = useState<'preview' | 'operation'>('preview')
  const [result, setResult] = useState<{ mode: 'saved' | 'undone'; count: number; repeat: boolean; saved?: DataPasteRow[]; pending?: DataPasteRow[] } | null>(null)
  const [lastImport, setLastImport] = useState<RawPasteLastImport | null>(null)
  const [undoConfirm, setUndoConfirm] = useState(false)
  const [historyNonce, setHistoryNonce] = useState(0)
  const [historyError, setHistoryError] = useState('')
  const [showAll, setShowAll] = useState(false)
  const dialog = useRef<HTMLElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const request = useRef<AbortController | null>(null)
  const mounted = useRef(true)
  const isApplying = useRef(false)
  const latestSessionCheck = useRef(assertSession)
  latestSessionCheck.current = assertSession
  const latestUndoState = useRef({ lastImport, undoConfirm })
  latestUndoState.current = { lastImport, undoConfirm }
  const isMutating = busy !== null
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
          setUndoConfirm(false); setErrorKind('operation'); setError('최근 저장 내역이 변경되었습니다. 원복 대상을 다시 확인해주세요.')
        }
        setLastImport(last); setHistoryError('')
      } })
      .catch(() => { if (active) setHistoryError('최근 저장 내역을 불러오지 못했습니다.') })
      .finally(() => window.clearTimeout(timer))
    return () => { active = false; controller.abort(); window.clearTimeout(timer) }
  }, [user.uid, historyNonce])

  useEffect(() => { if (undoConfirm) confirmButton.current?.focus() }, [undoConfirm])

  const change = (next: Partial<DataPasteInput>) => {
    if (isApplying.current) return
    request.current?.abort()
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
    if (operation === 'apply' && !input.text.trim()) return
    if (operation === 'undo' && (!lastImport?.canUndo || !undoConfirm)) return
    isApplying.current = true
    setBusy(operation === 'apply' ? 'preview' : 'undo'); setError(''); setErrorKind(operation === 'apply' ? 'preview' : 'operation')
    const controller = new AbortController()
    request.current = controller
    let stage: 'preview' | 'apply' | 'undo' = operation === 'apply' ? 'preview' : 'undo'
    let timer = window.setTimeout(() => controller.abort(), 55_000)
    try {
      if (operation === 'apply') {
        setPreview(null); setShowAll(false)
        if (new TextEncoder().encode(JSON.stringify(input)).length > 3_900_000) throw new Error('붙여넣은 자료가 너무 큽니다. 필요한 자료 열을 선택해 다시 복사해주세요.')
        const next = await previewRawPaste(user, input, () => latestSessionCheck.current(), controller.signal)
        if (!mounted.current || controller.signal.aborted) return
        setPreview(next)
        if (!next.plan.summary.ready || !next.plan.summary.updated) return
        window.clearTimeout(timer); timer = window.setTimeout(() => controller.abort(), 55_000)
        stage = 'apply'; setBusy('apply'); setErrorKind('operation')
        const applied = await applyRawPaste(user, input, next, () => latestSessionCheck.current(), controller.signal)
        if (!mounted.current) return
        const undone = Boolean(applied.alreadyUndone)
        const pending = next.plan.rows.filter(row => row.disposition === 'held')
        setResult({ mode: undone ? 'undone' : 'saved', count: applied.changedCount, repeat: undone || Boolean(applied.alreadyApplied), saved: undone ? [] : next.plan.rows.filter(row => row.disposition === 'update'), pending: undone ? [] : pending })
        if (applied.importId) setLastImport({ importId: applied.importId, kind: input.kind, period: next.plan.summary.detectedPeriod || input.period, changedCount: applied.changedCount, appliedAt: new Date().toISOString(), canUndo: Boolean(applied.canUndo) })
        setInput(previous => ({ ...previous, text: '' })); setPreview(null)
        if (!undone) onApplied(applied)
        setHistoryNonce(value => value + 1)
      } else if (lastImport) {
        const reverted = await undoRawPaste(user, lastImport.importId, () => latestSessionCheck.current(), controller.signal)
        if (!mounted.current) return
        setLastImport(previous => previous ? { ...previous, canUndo: false } : null)
        setResult({ mode: 'undone', count: reverted.restoredCount, repeat: reverted.alreadyUndone })
        setUndoConfirm(false); setPreview(null)
        onReverted(reverted)
      }
    } catch (caught) {
      if (!mounted.current) return
      setError(caught instanceof Error && caught.name !== 'AbortError' ? caught.message : stage === 'preview' ? '검토가 지연되고 있습니다. 저장하기를 눌러 다시 확인해주세요.' : '응답이 지연되고 있습니다. 최근 저장 내역을 확인한 뒤 다시 시도해주세요.')
      setHistoryNonce(value => value + 1)
    } finally {
      window.clearTimeout(timer); isApplying.current = false
      if (mounted.current) setBusy(null)
      if (request.current === controller) request.current = null
    }
  }
  const summary = preview?.plan.summary
  const rows = (preview?.plan.rows ?? []).filter(row => row.disposition !== 'out-of-scope' && row.disposition !== 'unmatched')
  const matchingCount = rows.filter(row => row.disposition === 'unchanged').length
  const differentRows = rows.filter(row => row.disposition !== 'unchanged').sort((left, right) => dispositionOrder[left.disposition] - dispositionOrder[right.disposition])
  const visibleRows = showAll ? differentRows : differentRows.slice(0, 30)
  const heldRows = differentRows.filter(row => row.disposition === 'held')
  const updatedRows = differentRows.filter(row => row.disposition === 'update')
  const blockingIssue = preview?.plan.issues.find(issue => issue.blocking || issue.severity === 'error')
  const hasDataError = Boolean(summary?.errorCount || error && errorKind === 'preview')
  const previewMessage = error && errorKind === 'preview' ? error : blockingIssue?.message
  const ready = Boolean(input.text.trim())

  const modal = <div className="raw-paste-overlay">
    <button type="button" className="raw-paste-scrim" tabIndex={-1} aria-label="자료 업데이트 닫기" disabled={isMutating} onClick={onClose}/>
    <section ref={dialog} className="raw-paste-dialog" role="dialog" aria-modal="true" aria-labelledby="raw-paste-title" tabIndex={-1} aria-busy={Boolean(busy)}>
      <header><div><ClipboardPaste size={20}/><h2 id="raw-paste-title">자료 업데이트</h2></div><button ref={closeButton} type="button" aria-label="닫기" disabled={isMutating} onClick={onClose}><X size={20}/></button></header>
      <div className="raw-paste-body">
        {undoConfirm && lastImport ? <section className="raw-paste-undo-confirm" aria-label="최근 저장 원복 확인"><Undo2 size={28}/><h3>최근 저장을 원복할까요?</h3><p><strong>{periodLabel(lastImport.period)} · {sourceKinds.find(source => source.kind === lastImport.kind)?.label}</strong></p><p>{lastImport.changedCount}건을 이번 저장 전 상태로 되돌립니다.</p><small>저장 후 수정되거나 연결된 고객이 있으면 원복을 중단합니다.</small></section> : result ? <div className="raw-paste-success" role="status"><Check size={26}/><h3>{result.mode === 'undone' ? result.repeat ? '이미 원복한 저장입니다.' : result.count + '건을 원복했습니다.' : result.repeat ? '이미 저장된 자료입니다.' : result.count + '건을 저장했습니다.'}</h3><p>{result.mode === 'undone' ? '고객 목록과 업체 화면을 저장 전 기준으로 갱신했습니다.' : '고객 목록과 업체 예상 수수료에 적용됐습니다.'}</p>{result.saved?.length ? <div className="raw-paste-pending raw-paste-saved"><strong>저장된 내용 {result.saved.length}건</strong><ul>{result.saved.map((row, index) => <li key={(row.leadId || '') + ':' + index}><b>{row.customerName} / {row.phoneLast4}</b><span>{rowDetail(row, input.kind)}</span></li>)}</ul></div> : null}{result.pending?.length ? <div className="raw-paste-pending"><strong>확인 필요 {result.pending.length}건 · 저장 보류</strong><ul>{result.pending.map((row, index) => <li key={(row.leadId || '') + ':' + index}><b>{row.customerName} / {row.phoneLast4}</b><span>{rowDetail(row, input.kind)}</span></li>)}</ul></div> : null}<button type="button" className="btn secondary" onClick={() => setResult(null)}>다른 자료 저장</button></div> : <>
          <div className="raw-paste-source-tabs" role="tablist" aria-label="자료 종류">
            {sourceKinds.map(({ kind, label, icon: Icon }, index) => <button key={kind} id={'raw-paste-tab-' + kind} type="button" role="tab" aria-selected={input.kind === kind} aria-controls="raw-paste-input-panel" tabIndex={input.kind === kind ? 0 : -1} disabled={isMutating} onClick={() => change({ kind })} onKeyDown={event => {
              const next = event.key === 'ArrowRight' ? (index + 1) % sourceKinds.length : event.key === 'ArrowLeft' ? (index + sourceKinds.length - 1) % sourceKinds.length : event.key === 'Home' ? 0 : event.key === 'End' ? sourceKinds.length - 1 : null
              if (next !== null) { event.preventDefault(); selectKind(next) }
            }}><Icon size={21}/><span>{label}</span></button>)}
          </div>
          <div id="raw-paste-input-panel" role="tabpanel" aria-labelledby={'raw-paste-tab-' + input.kind}>
            <label className="raw-paste-text-label" htmlFor="raw-paste-text">엑셀 붙여넣기<textarea id="raw-paste-text" aria-label="엑셀 붙여넣기" autoComplete="off" spellCheck={false} value={input.text} disabled={isMutating} onChange={event => change({ text: event.target.value })} placeholder="엑셀 내용을 여기에 붙여넣으세요 (Ctrl+V)" rows={7}/></label>
          </div>
          {(preview || busy === 'preview' || error && errorKind === 'preview') ? <section className="raw-paste-review" aria-label="검토 결과">
            <div className="raw-paste-verdicts" role="status">
              {summary?.detectedPeriod ? <span className="raw-paste-review-period">{periodLabel(summary.detectedPeriod)}</span> : null}
              {busy === 'preview' ? <span className="raw-paste-checking">검토 중…</span> : <>
                {error && errorKind === 'preview' ? <strong className="raw-paste-verdict different">검토 실패</strong> : null}
                {preview && !rows.length && !hasDataError ? <span className="raw-paste-checking">대상 없음</span> : null}
                {matchingCount > 0 ? <strong className="raw-paste-verdict match"><Check size={15} aria-hidden="true"/>맞음 {matchingCount}건</strong> : null}
                {updatedRows.length > 0 ? <strong className="raw-paste-verdict different">변경 {updatedRows.length}건</strong> : null}
                {heldRows.length > 0 ? <strong className="raw-paste-verdict different">확인 필요 {heldRows.length}건</strong> : null}
              </>}
            </div>
            {previewMessage && busy !== 'preview' ? <p className="raw-paste-error" role="alert">{previewMessage}</p> : null}
            {preview && !summary?.updated && !heldRows.length && !hasDataError && matchingCount > 0 && !busy ? <p className="raw-paste-nochange" role="status">이미 반영된 자료입니다. 변경사항이 없습니다.</p> : null}
            {heldRows.length > 0 && !summary?.updated && !hasDataError && !busy ? <p className="raw-paste-nochange" role="status">확인이 필요한 항목은 저장하지 않았습니다.</p> : null}
            {differentRows.length > 0 && busy !== 'preview' ? <><div className="raw-paste-table-scroll raw-paste-differences"><table aria-label="다른 자료"><thead><tr><th>고객</th><th>변경 내용</th></tr></thead><tbody>{visibleRows.map((row, index) => <tr key={(row.leadId || '') + ':' + index}><td><strong>{row.customerName || '고객 미확인'}{row.phoneLast4 ? ' / ' + row.phoneLast4 : ''}</strong></td><td><span className="raw-paste-disposition different">{row.disposition === 'held' ? '확인 필요 · 저장 보류' : '저장 대상'}</span><small className="raw-paste-change-detail">{rowDetail(row, input.kind)}</small></td></tr>)}</tbody></table></div>{differentRows.length > 30 ? <button type="button" className="raw-paste-more" onClick={() => setShowAll(value => !value)}>{showAll ? '접기' : '전체 ' + differentRows.length + '건 보기'}</button> : null}</> : null}
          </section> : null}
        </>}
        {!result && !undoConfirm && lastImport?.canUndo ? <p className="raw-paste-last-save">최근 저장 · {periodLabel(lastImport.period)} · {sourceKinds.find(source => source.kind === lastImport.kind)?.label} · {lastImport.changedCount}건</p> : null}
        {historyError ? <p className="raw-paste-history-error">{historyError} <button type="button" disabled={isMutating} onClick={() => setHistoryNonce(value => value + 1)}>다시 불러오기</button></p> : null}
        {error && errorKind === 'operation' ? <p className="raw-paste-error" role="alert">{error}</p> : null}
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
