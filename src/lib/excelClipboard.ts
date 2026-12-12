export interface ExcelClipboardData { text?: string; html?: string }
const MAX_BYTES = 4_000_000
const MAX_HTML_BYTES = 32_000_000
const MAX_ROWS = 20_010
const MAX_COLUMNS = 512
const MAX_CELLS = 500_000
const emptyMessage = '클립보드에 엑셀 내용이 없습니다. 엑셀 셀을 복사한 뒤 다시 눌러주세요.'
const deniedMessage = '클립보드 접근이 차단됐습니다. 브라우저 권한을 확인하거나 Chrome에서 붙여넣어주세요.'
const sizeMessage = '복사한 엑셀 내용이 너무 큽니다. 필요한 자료 범위만 다시 복사해주세요.'
class ExcelClipboardError extends Error {}
const normalized = (text: string) => text.replace(/\r\n?/g, '\n')
function checked(text: string, maxBytes = MAX_BYTES): string {
  if (text.length > maxBytes || new TextEncoder().encode(text).length > maxBytes) throw new ExcelClipboardError(sizeMessage)
  return text
}
const quoted = (text: string) => /[\t\n"]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text
const blockTags = new Set(['DIV','P','LI','UL','OL','PRE','BLOCKQUOTE'])
const ignoredTags = new Set(['SCRIPT','STYLE','TEMPLATE','NOSCRIPT','IMG','IMAGE','IFRAME','OBJECT','EMBED','LINK','META','BASE','SVG','MATH','AUDIO','VIDEO','SOURCE','TRACK'])
function cellText(node: Node): string {
  if (node.nodeType === 3) return normalized(node.nodeValue ?? '').replace(/\u00a0/g, ' ')
  if (node.nodeType !== 1) return ''
  const element = node as Element
  const tag = element.tagName.toUpperCase()
  if (ignoredTags.has(tag)) return ''
  if (tag === 'BR') return '\n'
  let text = ''
  for (const child of Array.from(node.childNodes)) {
    const block = child.nodeType === 1 && blockTags.has((child as Element).tagName.toUpperCase())
    if (block && text && !text.endsWith('\n')) text += '\n'
    text += cellText(child)
    if (block && child.nextSibling && !text.endsWith('\n')) text += '\n'
  }
  return text
}
function span(value: string | null, remaining?: number): number {
  if (value === '0' && remaining !== undefined) return remaining
  const number = value && /^\d+$/.test(value) ? Number(value) : 1
  return Number.isSafeInteger(number) && number > 0 ? number : 1
}
function tableText(html: string): string {
  if (typeof document === 'undefined') throw new ExcelClipboardError('이 브라우저에서는 엑셀 표를 읽지 못했습니다. 제목 행부터 다시 복사해주세요.')
  // Template contents stay inert: no nodes, scripts or remote resources are
  // attached to the live document. Only cell text is read from this fragment.
  const template = document.createElement('template')
  template.innerHTML = checked(html,MAX_HTML_BYTES)
  const table = template.content.querySelector('table')
  if (!table) throw new ExcelClipboardError(emptyMessage)
  const rows = Array.from(table.rows)
  if (!rows.length) throw new ExcelClipboardError(emptyMessage)
  if (rows.length > MAX_ROWS) throw new ExcelClipboardError(sizeMessage)
  const grid: (string | undefined)[][] = Array.from({length:rows.length}, () => [])
  let count = 0
  for (let rowIndex = 0; rowIndex < rows.length; rowIndex++) {
    let column = 0
    for (const cell of Array.from(rows[rowIndex].cells)) {
      while (grid[rowIndex][column] !== undefined) column++
      const width = span(cell.getAttribute('colspan'))
      const height = span(cell.getAttribute('rowspan'), rows.length - rowIndex)
      if (column + width > MAX_COLUMNS || rowIndex + height > rows.length || count + width * height > MAX_CELLS) throw new ExcelClipboardError(sizeMessage)
      for (let down = 0; down < height; down++) for (let across = 0; across < width; across++) {
        if (grid[rowIndex + down][column + across] !== undefined) throw new ExcelClipboardError('복사한 표의 병합 셀을 읽지 못했습니다. 엑셀에서 다시 복사해주세요.')
        grid[rowIndex + down][column + across] = ''
      }
      const value = cellText(cell)
      grid[rowIndex][column] = value.trim() ? value : ''
      count += width * height
      column += width
    }
  }
  const width = Math.max(...grid.map(row => row.length))
  if (width * grid.length > MAX_CELLS) throw new ExcelClipboardError(sizeMessage)
  const text = grid.map(row => Array.from({length:width}, (_, index) => quoted(row[index] ?? '')).join('\t')).join('\n')
  if (!text.trim()) throw new ExcelClipboardError(emptyMessage)
  return checked(text)
}
/** Called with event clipboard data; never reads or writes the system clipboard. */
export function parseExcelClipboard({text,html}: ExcelClipboardData): string {
  if (typeof text === 'string' && text.trim()) return checked(normalized(text))
  if (typeof html === 'string' && html.trim()) return tableText(html)
  throw new ExcelClipboardError(emptyMessage)
}
function beforeDeadline<T>(work: () => Promise<T>, deadline: number): Promise<T> {
  const remaining = deadline - Date.now()
  if (remaining <= 0) return Promise.reject(new ExcelClipboardError('클립보드 응답이 지연되고 있습니다. 엑셀을 다시 복사한 뒤 붙여넣기를 눌러주세요.'))
  return new Promise<T>((resolve,reject) => {
    const timer = setTimeout(() => reject(new ExcelClipboardError('클립보드 응답이 지연되고 있습니다. 엑셀을 다시 복사한 뒤 붙여넣기를 눌러주세요.')), remaining)
    Promise.resolve().then(work).then(value => {clearTimeout(timer);resolve(value)},error => {clearTimeout(timer);reject(error)})
  })
}
async function itemText(item: ClipboardItem, type: string, deadline: number): Promise<string> {
  const blob = await beforeDeadline(() => item.getType(type),deadline)
  const maxBytes = type === 'text/html' ? MAX_HTML_BYTES : MAX_BYTES
  if (blob.size > maxBytes) throw new ExcelClipboardError(sizeMessage)
  return checked(await beforeDeadline(() => blob.text(),deadline),maxBytes)
}
/** Call only from the user's explicit paste button click (user activation). */
export async function readExcelClipboard(): Promise<string> {
  const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard
  if (!clipboard) throw new ExcelClipboardError(deniedMessage)
  const deadline = Date.now() + 8_000
  let text = '', html = '', readable = false
  if (typeof clipboard.readText === 'function') {
    try { text = await beforeDeadline(() => clipboard.readText(),deadline); readable = true } catch (error) { if (error instanceof ExcelClipboardError) throw error /* Try HTML items supported by Excel/webviews. */ }
    if (text.trim()) return parseExcelClipboard({text})
  }
  if (typeof clipboard.read === 'function') {
    let items: ClipboardItem[] = []
    try { items = await beforeDeadline(() => clipboard.read(),deadline); readable = true } catch (error) { if (error instanceof ExcelClipboardError) throw error /* Report a safe browser permission error below. */ }
    for (const item of items) if (item.types.includes('text/plain')) {
      try { const plain = await itemText(item,'text/plain',deadline); if (plain.trim()) return parseExcelClipboard({text:plain}) } catch (error) { if (error instanceof ExcelClipboardError) throw error }
    }
    for (const item of items) if (item.types.includes('text/html')) {
      try { html = await itemText(item,'text/html',deadline); if (html.trim()) return parseExcelClipboard({html}) } catch (error) { if (error instanceof ExcelClipboardError) throw error }
    }
  }
  if (text.trim() || html.trim()) return parseExcelClipboard({text,html})
  throw new ExcelClipboardError(readable ? emptyMessage : deniedMessage)
}
