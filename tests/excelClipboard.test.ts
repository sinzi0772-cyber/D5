import { parseExcelClipboard, readExcelClipboard } from '../src/lib/excelClipboard'
function equal(actual: unknown, expected: unknown, message: string) { if (actual !== expected) throw new Error(message + ': unexpected result') }
function throws(work: () => unknown, expected: RegExp) { try { work() } catch (error) { if (error instanceof Error && expected.test(error.message)) return; throw error } throw new Error('Expected clipboard error') }
async function rejects(work: () => Promise<unknown>, expected: RegExp) { try { await work() } catch (error) { if (error instanceof Error && expected.test(error.message)) return; throw error } throw new Error('Expected clipboard rejection') }
const original = Object.getOwnPropertyDescriptor(navigator,'clipboard')
const setClipboard = (value: unknown) => Object.defineProperty(navigator,'clipboard',{configurable:true,value})
const html = '<html><body><!--StartFragment--><table><tr><th colspan="2">제목</th><th>상태</th></tr><tr><td rowspan="2">김**</td><td>1,000</td><td>예약</td></tr><tr><td></td><td>확정</td></tr></table><!--EndFragment--></body></html>'
try {
  const plain = 'A\tB\t\r\n1\t2\t\r\n'
  equal(parseExcelClipboard({text:plain,html:'<table><tr><td>ignored</td></tr></table>'}), 'A\tB\t\n1\t2\t\n', 'Plain text first, trailing blank columns retained')
  equal(parseExcelClipboard({text:'',html}), '제목\t\t상태\n김**\t1,000\t예약\n\t\t확정', 'Excel HTML merged cells form a rectangle')
  equal(parseExcelClipboard({html:'<table><tr><td>A&quot;B<br>C\tD</td><td></td></tr></table>'}), '"A""B\nC\tD"\t', 'Quotes, tabs and cell newlines are escaped')
  equal(parseExcelClipboard({html:'<table><tr><td><div>첫 줄</div><div>다음 줄</div></td><td>&nbsp;</td></tr></table>'}), '"첫 줄\n다음 줄"\t', 'Block lines and blank cells are preserved')
  equal(parseExcelClipboard({html:'<table><tr><td rowspan="0">A</td><td>B</td></tr><tr><td>C</td></tr></table>'}), 'A\tB\n\tC', 'Zero rowspan covers remaining rows')
  ;(window as unknown as {__clipboardScriptRan?:boolean}).__clipboardScriptRan = false
  equal(parseExcelClipboard({html:'<table><tr><td>Safe<script>window.__clipboardScriptRan=true</script><img src="https://clipboard-test.invalid/leak"><iframe src="https://clipboard-test.invalid/frame"></iframe></td></tr></table>'}), 'Safe', 'HTML scripts/resources are ignored in inert template')
  equal((window as unknown as {__clipboardScriptRan?:boolean}).__clipboardScriptRan,false,'Pasted scripts never execute')
  throws(()=>parseExcelClipboard({text:' \t\r\n'}),/엑셀 내용이 없습니다/)
  throws(()=>parseExcelClipboard({html:'<p>not a table</p>'}),/엑셀 내용이 없습니다/)
  throws(()=>parseExcelClipboard({text:'가'.repeat(1_333_334)}),/너무 큽니다/)
  const largeHtml = '<!--' + 'x'.repeat(4_000_100) + '--><table><tr><td>작은 자료</td></tr></table>'
  equal(parseExcelClipboard({html:largeHtml}),'작은 자료','Large Excel HTML metadata can normalize to small TSV')
  throws(()=>parseExcelClipboard({html:'<!--' + 'x'.repeat(32_000_001) + '-->'}),/너무 큽니다/)
  throws(()=>parseExcelClipboard({html:'<table><tr><td colspan="512">A</td></tr>' + '<tr><td>B</td></tr>'.repeat(1000) + '</table>'}),/너무 큽니다/)

  throws(()=>parseExcelClipboard({html:'<table><tr><td colspan="513">A</td></tr></table>'}),/너무 큽니다/)
  let reads = 0
  setClipboard({readText:async()=>{reads++;return plain},read:async()=>{throw Error('HTML should not be read')}})
  equal(reads,0,'No clipboard access at module import/parse time')
  equal(await readExcelClipboard(),'A\tB\t\n1\t2\t\n','Explicit plain clipboard read')
  equal(reads,1,'Reads clipboard only when helper called')
  setClipboard({readText:async()=>'',read:async()=>[{types:['text/html'],getType:async()=>new Blob([html],{type:'text/html'})}]})
  equal(await readExcelClipboard(),'제목\t\t상태\n김**\t1,000\t예약\n\t\t확정','Empty plain falls back to Excel HTML item')
  setClipboard({readText:async()=>'',read:async()=>[{types:['text/html'],getType:async()=>new Blob([largeHtml],{type:'text/html'})}]})
  equal(await readExcelClipboard(),'작은 자료','HTML ClipboardItem uses HTML size cap rather than TSV cap')
  setClipboard({readText:async()=>{throw new DOMException('Denied','NotAllowedError')},read:async()=>[{types:['text/html'],getType:async()=>new Blob([html],{type:'text/html'})}]})
  equal(await readExcelClipboard(),'제목\t\t상태\n김**\t1,000\t예약\n\t\t확정','Denied plain can still use HTML item')
  setClipboard({read:async()=>[{types:['text/html','text/plain'],getType:async(type:string)=>new Blob([type==='text/plain'?plain:html],{type})}]})
  equal(await readExcelClipboard(),'A\tB\t\n1\t2\t\n','Plain item wins over HTML item')
  let htmlReads = 0
  setClipboard({read:async()=>[{types:['text/html','text/plain'],getType:async(type:string)=>{if(type==='text/html'){htmlReads++;throw Error('HTML must not be requested')}return new Blob([plain],{type})}}]})
  equal(await readExcelClipboard(),'A\tB\t\n1\t2\t\n','Nonempty plain item returns before requesting HTML')
  equal(htmlReads,0,'Usable plain data cannot be blocked by inaccessible HTML')
  setClipboard({readText:async()=>{throw Error('Denied')},read:async()=>{throw Error('Denied')}})
  await rejects(readExcelClipboard,/클립보드 접근이 차단/)
  setClipboard(undefined)
  await rejects(readExcelClipboard,/클립보드 접근이 차단/)
  setClipboard({readText:async()=>'',read:async()=>[]})
  await rejects(readExcelClipboard,/엑셀 내용이 없습니다/)
  const nativeSetTimeout = window.setTimeout, nativeClearTimeout = window.clearTimeout, nativeNow = Date.now
  const timers = new Map<number,()=>void>();let timerId = 0, clock = 1000, lateReads = 0
  try {
    Date.now = () => clock
    window.setTimeout = ((callback:TimerHandler) => {const id=++timerId;timers.set(id,callback as ()=>void);return id}) as typeof window.setTimeout
    window.clearTimeout = ((id:number|undefined) => {if(id !== undefined)timers.delete(id)}) as typeof window.clearTimeout
    setClipboard({readText:()=>new Promise<string>(()=>{}),read:async()=>{lateReads++;return[]}})
    const waiting = readExcelClipboard()
    await Promise.resolve();await Promise.resolve();clock += 8001
    for(const callback of [...timers.values()])callback()
    await rejects(()=>waiting,/응답이 지연/)
    equal(lateReads,0,'Timeout does not launch a second clipboard request after deadline')
  } finally {window.setTimeout=nativeSetTimeout;window.clearTimeout=nativeClearTimeout;Date.now=nativeNow}
  console.log('excelClipboard: plaintext, inert HTML merged cells, escaped TSV, empty/size limits and mocked clipboard fallbacks passed')
} finally {
  if (original) Object.defineProperty(navigator,'clipboard',original)
  else Reflect.deleteProperty(navigator,'clipboard')
}
