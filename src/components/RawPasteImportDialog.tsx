import { useEffect, useRef, useState, type ClipboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { Check, ClipboardPaste, FileSpreadsheet, NotebookPen, Repeat2, Undo2, X } from 'lucide-react'
import type { User } from 'firebase/auth'
import type { DataPasteInput } from '../lib/dataPasteTypes'
import type { SourceComparison } from '../lib/sourceComparison'
import { parseExcelClipboard, readExcelClipboard } from '../lib/excelClipboard'
import { applyRawPaste, checkRawPaste, previewRawPaste, undoRawPaste, type RawPasteApplied, type RawPasteLastImport, type RawPastePreview, type RawPasteUndone } from '../lib/rawPasteClient'
import './RawPasteImportDialog.css'

const sourceKinds = [
  { kind: 'lumpSum', label: '판매주문 상세현황', icon: FileSpreadsheet },
  { kind: 'subscription', label: '가전구독/서비스구독 주문조회', icon: Repeat2 },
  { kind: 'appointments', label: '약속사항 관리', icon: NotebookPen },
] as const
const periodLabel = (period?: string) => period ? period.replace(/^(\d{4})-(\d{2})$/, (_, year, month) => year + '년 ' + Number(month) + '월') : ''
const sourceDifferenceCount = (comparison: SourceComparison) => comparison.summary.changedRows + comparison.summary.addedRows + comparison.summary.removedRows

function SourceReview({ comparison, showAll, onToggle }: { comparison?: SourceComparison; showAll: boolean; onToggle: () => void }) {
  const available = comparison && (comparison.status === 'matched' || comparison.status === 'different')
  const differentCount = available ? sourceDifferenceCount(comparison) : 0
  const differences = comparison?.differences ?? []
  const visible = showAll ? differences : differences.slice(0, 30)
  return <section className="raw-paste-review" aria-label="원본 비교 결과">
    {comparison?.referenceFile ? <p className="raw-paste-reference">비교 원본 · {comparison.referenceFile}{comparison.referencePeriod ? ' · ' + periodLabel(comparison.referencePeriod) : ''}</p> : null}
    <div className="raw-paste-verdicts" role="status">
      {available ? <><strong className="raw-paste-verdict match"><Check size={15} aria-hidden="true"/>맞음 {comparison.summary.matchedRows.toLocaleString('ko-KR')}행</strong><strong className={'raw-paste-verdict ' + (differentCount ? 'different' : 'match')}>다름 {differentCount.toLocaleString('ko-KR')}행</strong></> : <strong className="raw-paste-verdict different">{comparison?.status === 'invalid' ? '원본 비교 불가' : '비교할 원본 없음'}</strong>}
    </div>
    {available && differentCount === 0 ? <p className="raw-paste-nochange" role="status">원본과 모두 일치합니다.</p> : null}
    {!available && comparison?.message ? <p className="raw-paste-nochange">{comparison.message}</p> : null}
    {available && differences.length ? <><div className="raw-paste-table-scroll raw-paste-differences"><table aria-label="원본과 다른 자료"><thead><tr><th>자료 행</th><th>다른 내용</th></tr></thead><tbody>{visible.map((row, index) => <tr key={(row.sourceRow ?? '') + ':' + (row.pastedRow ?? '') + ':' + index}><td><strong>{row.customerName || '원본 자료'}{row.phoneLast4 ? ' / ' + row.phoneLast4 : ''}</strong><small className="raw-paste-row-number">{row.sourceRow ? '원본 ' + row.sourceRow + '행' : ''}{row.sourceRow && row.pastedRow ? ' · ' : ''}{row.pastedRow ? '붙여넣기 ' + row.pastedRow + '행' : ''}</small></td><td><span className="raw-paste-disposition different">{row.type === 'added' ? '추가된 행' : row.type === 'removed' ? '빠진 행' : '값 다름'}</span>{row.changes.map((change, changeIndex) => <small className="raw-paste-change-detail" key={change.column + ':' + changeIndex}><b>{change.column}</b> {change.before ?? '없음'} → {change.after ?? '없음'}</small>)}</td></tr>)}</tbody></table></div>{differences.length > 30 ? <button type="button" className="raw-paste-more" onClick={onToggle}>{showAll ? '접기' : '전체 ' + differences.length + '행 보기'}</button> : null}</> : null}
  </section>
}

export function RawPasteImportDialog({ user, assertSession, onClose, onApplied, onReverted }: {
  user: User
  assertSession: () => void
  onClose: () => void
  onApplied: (result: RawPasteApplied) => void
  onReverted: (result: RawPasteUndone) => void
}) {
  const [input, setInput] = useState<DataPasteInput>(() => {
    const source = typeof window === 'undefined' ? '' : new URLSearchParams(window.location.search).get('source')
    return { kind: source === 'subscription' || source === 'appointments' ? source : 'lumpSum', period: '', text: '', scope: 'detected-month' }
  })
  const [preview, setPreview] = useState<RawPastePreview | null>(null)
  const [busy, setBusy] = useState<'preview' | 'apply' | 'undo' | null>(null)
  const [error, setError] = useState('')
  const [errorKind, setErrorKind] = useState<'preview' | 'operation'>('preview')
  const [result, setResult] = useState<{ mode: 'saved' | 'undone'; count: number; repeat: boolean; sourceComparison?: SourceComparison } | null>(null)
  const [lastImport, setLastImport] = useState<RawPasteLastImport | null>(null)
  const [undoConfirm, setUndoConfirm] = useState(false)
  const [historyNonce, setHistoryNonce] = useState(0)
  const [historyError, setHistoryError] = useState('')
  const [showAll, setShowAll] = useState(false)
  const [readingClipboard, setReadingClipboard] = useState(false)
  const clipboardReading = useRef(false)
  const inputRevision = useRef(0)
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
  const pasteInput = useRef<HTMLTextAreaElement>(null)
  const pasteWatch = useRef<number | undefined>(undefined)
  const pasteDelivery = useRef(0)
  const cancelPasteWatch = () => { window.clearTimeout(pasteWatch.current); pasteWatch.current = undefined }

  useEffect(() => {
    mounted.current = true
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    if (pasteInput.current) pasteInput.current.focus({ preventScroll: true })
    else closeButton.current?.focus()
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
      window.clearTimeout(pasteWatch.current)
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
    cancelPasteWatch()
    inputRevision.current++
    setInput(previous => ({ ...previous, ...next }))
    setPreview(null); setError(''); setShowAll(false)
  }
  const focusPaste = () => {
    if (isApplying.current) return
    pasteInput.current?.focus({ preventScroll: true })
    pasteInput.current?.select()
  }
  const acceptPaste = (text: string, insertAtSelection = false) => {
    const target = pasteInput.current
    const start = insertAtSelection && target ? target.selectionStart : 0
    const end = insertAtSelection && target ? target.selectionEnd : target?.value.length ?? input.text.length
    const previous = target?.value ?? input.text
    const next = previous.slice(0, start) + text + previous.slice(end)
    if (new TextEncoder().encode(next).length > 3_900_000) throw new Error('붙여넣은 자료가 너무 큽니다. 필요한 자료 열을 선택해 다시 복사해주세요.')
    change({ text: next })
    const revision = inputRevision.current
    window.requestAnimationFrame(() => {
      if (!mounted.current || inputRevision.current !== revision || !pasteInput.current) return
      pasteInput.current.focus({ preventScroll: true })
      pasteInput.current.setSelectionRange(start + text.length, start + text.length)
    })
  }
  const handlePaste = (event: ClipboardEvent<HTMLElement>) => {
    if (isApplying.current || !pasteInput.current) return
    pasteDelivery.current++; cancelPasteWatch()
    event.preventDefault(); event.stopPropagation()
    try {
      acceptPaste(parseExcelClipboard({ text: event.clipboardData.getData('text/plain'), html: event.clipboardData.getData('text/html') }), event.target === pasteInput.current)
    } catch (caught) {
      setErrorKind('preview'); setError(caught instanceof Error ? caught.message : '붙여넣을 자료를 읽지 못했습니다. 다시 복사해주세요.')
    }
  }
  const pasteFromClipboard = async () => {
    if (isApplying.current || clipboardReading.current) return
    cancelPasteWatch()
    clipboardReading.current = true; setReadingClipboard(true); setError('')
    const revision = inputRevision.current
    try {
      const text = await readExcelClipboard()
      if (mounted.current && !isApplying.current && inputRevision.current === revision && pasteInput.current) acceptPaste(text)
    } catch (caught) {
      if (mounted.current && inputRevision.current === revision) {
        setErrorKind('preview'); setError(caught instanceof Error ? caught.message : '클립보드를 읽지 못했습니다. 다시 복사해주세요.')
      }
    } finally {
      clipboardReading.current = false
      if (mounted.current) setReadingClipboard(false)
    }
  }
  const selectKind = (index: number) => {
    const kind = sourceKinds[index].kind
    change({ kind })
    document.getElementById('raw-paste-tab-' + kind)?.focus()
  }
  const run = async (operation: 'apply' | 'undo') => {
    if (isApplying.current || clipboardReading.current) return
    if (operation === 'apply' && !input.text.trim()) return
    if (operation === 'undo' && (!lastImport?.canUndo || !undoConfirm)) return
    cancelPasteWatch()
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
        setResult({ mode: undone ? 'undone' : 'saved', count: applied.changedCount, repeat: undone || Boolean(applied.alreadyApplied), sourceComparison: undone ? undefined : next.sourceComparison })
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
  const ready = Boolean(input.text.trim())

  const modal = <div className="raw-paste-overlay">
    <button type="button" className="raw-paste-scrim" tabIndex={-1} aria-label="자료 업데이트 닫기" disabled={isMutating} onClick={onClose}/>
    <section ref={dialog} className="raw-paste-dialog" onPasteCapture={handlePaste} onKeyDownCapture={event => {
      if ((!event.ctrlKey && !event.metaKey) || event.key.toLowerCase() !== 'v' || isApplying.current || clipboardReading.current || !pasteInput.current) return
      cancelPasteWatch()
      const revision = inputRevision.current, delivered = pasteDelivery.current
      pasteWatch.current = window.setTimeout(() => {
        pasteWatch.current = undefined
        if (!mounted.current || isApplying.current || clipboardReading.current || !pasteInput.current || inputRevision.current !== revision || pasteDelivery.current !== delivered) return
        setErrorKind('preview'); setError('브라우저에서 붙여넣기가 전달되지 않았습니다. 위의 붙여넣기 버튼을 눌러주세요.')
      }, 1_200)
    }} role="dialog" aria-modal="true" aria-labelledby="raw-paste-title" tabIndex={-1} aria-busy={Boolean(busy) || readingClipboard}>
      <header><div><ClipboardPaste size={20}/><h2 id="raw-paste-title">자료 업데이트</h2></div><button ref={closeButton} type="button" aria-label="닫기" disabled={isMutating} onClick={onClose}><X size={20}/></button></header>
      <div className="raw-paste-body">
        {undoConfirm && lastImport ? <section className="raw-paste-undo-confirm" aria-label="최근 저장 원복 확인"><Undo2 size={28}/><h3>최근 저장을 원복할까요?</h3><p><strong>{periodLabel(lastImport.period)} · {sourceKinds.find(source => source.kind === lastImport.kind)?.label}</strong></p><p>{lastImport.changedCount}건을 이번 저장 전 상태로 되돌립니다.</p><small>저장 후 수정되거나 연결된 고객이 있으면 원복을 중단합니다.</small></section> : result ? <div className="raw-paste-success" role="status"><Check size={26}/><h3>{result.mode === 'undone' ? result.repeat ? '이미 원복한 저장입니다.' : result.count + '건을 원복했습니다.' : result.repeat ? '이미 저장된 자료입니다.' : '저장했습니다.'}</h3>{result.mode === 'undone' ? <p>고객 목록과 업체 화면을 저장 전 기준으로 갱신했습니다.</p> : <SourceReview comparison={result.sourceComparison} showAll={showAll} onToggle={() => setShowAll(value => !value)}/>}<button type="button" className="btn secondary" onClick={() => { setResult(null); setShowAll(false) }}>다른 자료 저장</button></div> : <>
          <div className="raw-paste-source-tabs" role="tablist" aria-label="자료 종류">
            {sourceKinds.map(({ kind, label, icon: Icon }, index) => <button key={kind} id={'raw-paste-tab-' + kind} type="button" role="tab" aria-selected={input.kind === kind} aria-controls="raw-paste-input-panel" tabIndex={input.kind === kind ? 0 : -1} disabled={isMutating} onClick={() => { change({ kind }); focusPaste() }} onKeyDown={event => {
              if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') { focusPaste(); return }
              const next = event.key === 'ArrowRight' ? (index + 1) % sourceKinds.length : event.key === 'ArrowLeft' ? (index + sourceKinds.length - 1) % sourceKinds.length : event.key === 'Home' ? 0 : event.key === 'End' ? sourceKinds.length - 1 : null
              if (next !== null) { event.preventDefault(); selectKind(next) }
            }}><Icon size={21}/><span>{label}</span></button>)}
          </div>
          <div id="raw-paste-input-panel" role="tabpanel" aria-labelledby={'raw-paste-tab-' + input.kind}>
            <div className="raw-paste-input-toolbar"><label className="raw-paste-text-label" htmlFor="raw-paste-text">엑셀 붙여넣기</label><button type="button" className="btn secondary raw-paste-clipboard-button" disabled={isMutating || readingClipboard} onClick={() => void pasteFromClipboard()}><ClipboardPaste size={15}/>{readingClipboard ? '불러오는 중…' : '붙여넣기'}</button></div>
            <textarea ref={pasteInput} className="raw-paste-textarea" id="raw-paste-text" aria-label="엑셀 붙여넣기" aria-describedby="raw-paste-input-status" autoComplete="off" spellCheck={false} value={input.text} disabled={isMutating} onChange={event => change({ text: event.target.value })} placeholder="엑셀 내용을 여기에 붙여넣으세요 (Ctrl+V)" rows={7}/>
            <p className={'raw-paste-input-status' + (input.text.trim() ? ' received' : '')} id="raw-paste-input-status" role="status">{readingClipboard ? '클립보드 읽는 중…' : input.text.trim() ? '입력됨' : '붙여넣기 대기'}</p>
          </div>
          {busy === 'preview' ? <p className="raw-paste-checking" role="status">검토 중…</p> : preview ? <SourceReview comparison={preview.sourceComparison} showAll={showAll} onToggle={() => setShowAll(value => !value)}/> : null}
          {preview?.applyMessage && !busy ? <p className="raw-paste-application-note">고객 반영은 별도 확인이 필요합니다.</p> : null}
          {error && errorKind === 'preview' && busy !== 'preview' ? <p className="raw-paste-error" role="alert">{error}</p> : null}
        </>}
        {!result && !undoConfirm && lastImport?.canUndo ? <p className="raw-paste-last-save">최근 저장 · {periodLabel(lastImport.period)} · {sourceKinds.find(source => source.kind === lastImport.kind)?.label} · {lastImport.changedCount}건</p> : null}
        {historyError ? <p className="raw-paste-history-error">{historyError} <button type="button" disabled={isMutating} onClick={() => setHistoryNonce(value => value + 1)}>다시 불러오기</button></p> : null}
        {error && errorKind === 'operation' ? <p className="raw-paste-error" role="alert">{error}</p> : null}
      </div>
      <footer>
        <button type="button" className="btn secondary" disabled={isMutating} onClick={() => undoConfirm ? setUndoConfirm(false) : onClose()}>{undoConfirm ? '돌아가기' : '닫기'}</button>
        {undoConfirm ? <button ref={confirmButton} type="button" className="btn raw-paste-undo-button" disabled={isMutating || readingClipboard || !lastImport?.canUndo} onClick={() => void run('undo')}><Undo2 size={15}/>{busy === 'undo' ? '원복 중…' : '원복 확정'}</button> : <>
          <button type="button" className="btn secondary" disabled={isMutating || readingClipboard || !lastImport?.canUndo} title={lastImport?.canUndo ? '본인 계정의 최근 저장을 되돌립니다.' : '원복할 최근 저장이 없습니다.'} onClick={() => { setError(''); setUndoConfirm(true) }}><Undo2 size={15}/>원복하기</button>
          {!result ? <button type="button" className="btn primary" disabled={Boolean(busy) || readingClipboard || !ready} onClick={() => void run('apply')}>{busy === 'apply' ? '저장 중…' : busy === 'preview' ? '검토 중…' : '저장하기'}</button> : null}
        </>}
      </footer>
    </section>
  </div>
  return typeof document === 'undefined' ? modal : createPortal(modal, document.body)
}
