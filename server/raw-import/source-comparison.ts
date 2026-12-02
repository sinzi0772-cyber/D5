import { createHash } from 'node:crypto'
import { brotliDecompressSync } from 'node:zlib'
import type { DataPasteInput } from '../../src/lib/dataPasteTypes'
import type { SourceComparison, SourceComparisonChange, SourceComparisonDifference } from '../../src/lib/sourceComparison'
import { customerIdentityKey, readTsv } from '../../src/lib/salesRaw'
import { SOURCE_REFERENCES_BROTLI } from './source-references.generated'

export interface SourceReferenceRow { sourceRow: number; keyHash: string; rowHash: string; otherHash: string; identityHash?: string; safeCells: Record<string, string> }
export interface SourceReference { version: 1; kind: DataPasteInput['kind']; period: string; fileName: string; fileHash: string; headers: string[]; rows: SourceReferenceRow[] }
export interface SourceComparisonOptions { allowedIdentities?: ReadonlySet<string> }
type SourceRow = SourceReferenceRow & { customerName?: string; phoneLast4?: string }
const sha = (value: string) => createHash('sha256').update(value).digest('hex')
const normHeader = (value: string) => value.normalize('NFKC').replace(/[\s\uFEFF"']/g, '')
const normText = (value: string) => value.normalize('NFKC').replace(/\r\n?/g, '\n').trim()
const moneyHeaders = new Set(['판매금액','결제금액','잔액','일시불금액','멤버십혜택기준금액','월납입금','월요금','총금액','상품금액','가입비','선납금','판매수량','취소수량','수량'])
const dateHeaders = new Set(['주문일자','주문일','판매일','판매일자','판매확정일','주문취소일','취소일자','배송요청일','LGE배송요청일','인수일자','매출일자','입력일자','약속일자','알림일자','완료/취소일','매장방문알림톡발송일시'])
const textHeaders = new Set(['판매경로1','판매경로2','주문상태','계약상태','배송상태','물류상태','LGE주문상태','물류주문상태','주문확정여부','주문구분','주문유형','약속유형','약속상태','매장방문알림톡발송여부'])
const normalizedNumber = (value: string): string | undefined => {
  if (!value) return ''
  const clean = value.replace(/[,\s₩원]/g, '')
  if (!/^(?:-?\d+(?:\.\d+)?|\(\d+(?:\.\d+)?\))$/.test(clean)) return undefined
  const number = Number(clean.replace(/[()]/g, '')) * (clean.startsWith('(') ? -1 : 1)
  return Number.isFinite(number) ? String(number) : undefined
}
const normalizedDate = (value: string): string | undefined => {
  if (!value) return ''
  const found = value.match(/^(\d{4})[-./년]\s?(\d{1,2})[-./월]\s?(\d{1,2})일?(?:(?:[ T]+)(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/)
  if (!found) return undefined
  const [, year, month, day, hour = '0', minute = '0', second = '0'] = found
  const date = year + '-' + month.padStart(2,'0') + '-' + day.padStart(2,'0')
  const time = hour.padStart(2,'0') + ':' + minute.padStart(2,'0') + ':' + second.padStart(2,'0')
  const checked = new Date(date + 'T' + time + 'Z')
  if (!Number.isFinite(checked.getTime()) || checked.toISOString().slice(0,19) !== date + 'T' + time) return undefined
  return date + (time === '00:00:00' ? '' : ' ' + time)
}
const canonicalCell = (header: string, value: string) => {
  const clean = normText(value)
  return moneyHeaders.has(header) ? normalizedNumber(clean) ?? clean : dateHeaders.has(header) ? normalizedDate(clean) ?? clean : clean
}
const safeCell = (header: string, value: string): string | undefined => {
  if (moneyHeaders.has(header)) return normalizedNumber(value) ?? '값 있음'
  if (dateHeaders.has(header)) return normalizedDate(value) ?? '값 있음'
  if (textHeaders.has(header)) return value.length <= 80 && !/[\r\n]/.test(value) && !/\d{5,}/.test(value) ? value : '값 있음'
  return undefined
}
const namedHeaders = (headers: readonly string[]) => headers.map((name,index) => normHeader(name) || '#blank:' + index)
function sourceRow(kind: DataPasteInput['kind'], headers: string[], fields: readonly string[], row: number): SourceRow {
  const cells = headers.map((header,index) => canonicalCell(header,fields[index] ?? ''))
  const field = (name: string) => cells[headers.indexOf(name)] ?? ''
  const name = field(kind === 'appointments' ? '약속고객명' : headers.includes('구매고객명') ? '구매고객명' : '고객명')
  const phone = field(kind === 'lumpSum' ? headers.includes('구매고객휴대폰번호') ? '구매고객휴대폰번호' : '핸드폰번호' : '전화번호')
  const identity = customerIdentityKey(name,phone)
  let key: unknown[]
  if (kind === 'lumpSum') key = ['cash',field('주문번호'),field('라인')]
  else if (kind === 'subscription') {
    const pair = [['BEST주문번호','BEST주문라인번호'],['LGE주문번호','LGE주문라인번호'],['계약번호','CSMS계약라인번호']].find(pair => pair.every(name => field(name)))
    key = pair ? ['sub',...pair.flatMap(name => [name,field(name)])] : ['sub-fallback',name,phone,field('주문일자'),field('제품순번'),field('모델명'),field('제품코드')]
  } else key = field('상담예약번호') ? ['appointment',field('상담예약번호')] : ['appointment-fallback',name,phone,field('입력일자'),field('약속유형'),field('등록지점')]
  const safeCells: Record<string,string> = {}
  headers.forEach((header,index) => { const safe = safeCell(header,cells[index]); if (safe !== undefined) safeCells[header] = safe })
  const [customerName,phoneLast4] = identity.split('|')
  return { sourceRow:row,keyHash:sha(JSON.stringify(key)),rowHash:sha(JSON.stringify(cells)),otherHash:sha(JSON.stringify(cells.filter((_value,index) => !moneyHeaders.has(headers[index]) && !dateHeaders.has(headers[index]) && !textHeaders.has(headers[index])))),...(identity ? {identityHash:sha(identity),customerName,phoneLast4} : {}),safeCells }
}
function footer(kind: DataPasteInput['kind'],headers: string[],fields: readonly string[]) {
  if (kind === 'appointments') return false
  const field = (name: string) => normText(fields[headers.indexOf(name)] ?? '')
  const emptyIdentity = kind === 'lumpSum' ? !field('주문번호') && !field(headers.includes('구매고객명') ? '구매고객명' : '고객명') : !field('구매고객명') && !field('전화번호') && !field('BEST주문번호') && !field('LGE주문번호') && !field('계약번호')
  return emptyIdentity && (fields.some(value => /^(?:합계|총계|총합계)$/.test(normText(value))) || kind === 'subscription' && !field('주문일자') && !!field('멤버십혜택기준금액') && normalizedNumber(field('멤버십혜택기준금액')) !== undefined)
}
export function createSourceReference(input: { kind: DataPasteInput['kind']; period: string; fileName: string; fileHash: string; headers: string[]; rows: {fields:string[];sourceRow:number}[] }): SourceReference {
  const headers = namedHeaders(input.headers)
  if (headers.some((name,index) => !name.startsWith('#blank:') && headers.indexOf(name) !== index)) throw new Error('Duplicate original headers')
  return {version:1,kind:input.kind,period:input.period,fileName:input.fileName,fileHash:input.fileHash,headers,
    rows:input.rows.filter(row => row.fields.some(value => normText(value)) && !footer(input.kind,headers,row.fields)).map(row => {
      const {customerName:_name,phoneLast4:_phone,...safe} = sourceRow(input.kind,headers,row.fields,row.sourceRow)
      return safe
    })}
}
const emptySummary = () => ({matchedRows:0,changedRows:0,addedRows:0,removedRows:0,totalRows:0})
const unavailable = (message: string): SourceComparison => ({status:'unavailable',summary:emptySummary(),differences:[],message})
const invalid = (reference: SourceReference, message: string): SourceComparison => ({status:'invalid',referenceFile:reference.fileName,referencePeriod:reference.period,summary:emptySummary(),differences:[],message})
function privateChanges(original: SourceReferenceRow, pasted: SourceRow): SourceComparisonChange[] {
  const columns = [...new Set([...Object.keys(original.safeCells),...Object.keys(pasted.safeCells)])]
  const changes = columns.filter(column => original.safeCells[column] !== pasted.safeCells[column]).map(column => ({column,before:original.safeCells[column],after:pasted.safeCells[column]}))
  if (original.otherHash !== pasted.otherHash) changes.push({column:'기타 원본 항목',before:'변경 전',after:'변경 후'})
  return changes.length ? changes : [{column:'기타 원본 항목',before:'변경 전',after:'변경 후'}]
}
export function compareSourceAgainstReference(input: DataPasteInput, reference: SourceReference, options: SourceComparisonOptions = {}): SourceComparison {
  if (input.kind !== reference.kind || input.period !== reference.period) return unavailable('비교할 원본 자료가 없습니다.')
  const parsed = readTsv(input.text)
  if (parsed.issues.length) return invalid(reference,parsed.issues[0].message)
  const headerIndex = parsed.records.findIndex((record,index) => index < 20 && namedHeaders(record.fields).length === reference.headers.length && namedHeaders(record.fields).every((header,col) => header === reference.headers[col]))
  if (headerIndex < 0) return invalid(reference,'원본 엑셀과 열 제목 또는 열 순서가 다릅니다. 제목 행부터 전체 열을 복사해주세요.')
  const data = parsed.records.slice(headerIndex+1)
  if (data.some(record => record.fields.length !== reference.headers.length)) return invalid(reference,'원본 엑셀과 열 개수가 다릅니다. 전체 열을 다시 복사해주세요.')
  const allowed = options.allowedIdentities ? new Set([...options.allowedIdentities].map(sha)) : undefined
  if (allowed && !allowed.size) return unavailable('대조할 담당 고객 자료가 없습니다.')
  const inScope = (row: SourceReferenceRow) => !allowed || !!row.identityHash && allowed.has(row.identityHash)
  const originals = reference.rows.filter(inScope)
  const pasted = data.filter(record => !footer(input.kind,reference.headers,record.fields)).map((record,index) => sourceRow(input.kind,reference.headers,record.fields,headerIndex+index+2)).filter(inScope)
  if (allowed && !originals.length && !pasted.length) return unavailable('대조할 담당 고객 자료가 없습니다.')
  const summary = {...emptySummary(),totalRows:pasted.length}
  const remaining = new Set(originals)
  const exact = new Map<string,SourceReferenceRow[]>()
  for (const row of originals) { const rows=exact.get(row.rowHash) ?? [];rows.push(row);exact.set(row.rowHash,rows) }
  const unmatched: SourceRow[] = []
  for (const row of pasted) { const matched=exact.get(row.rowHash)?.shift();if(matched){remaining.delete(matched);summary.matchedRows++}else unmatched.push(row) }
  const byKey = new Map<string,SourceReferenceRow[]>()
  for (const row of remaining) {const rows=byKey.get(row.keyHash) ?? [];rows.push(row);byKey.set(row.keyHash,rows)}
  const differences: SourceComparisonDifference[] = []
  for (const row of unmatched) {
    const original=byKey.get(row.keyHash)?.shift()
    const display={...(row.customerName ? {customerName:row.customerName,phoneLast4:row.phoneLast4} : {}),pastedRow:row.sourceRow}
    if(original){remaining.delete(original);summary.changedRows++;differences.push({...display,sourceRow:original.sourceRow,type:'changed',changes:privateChanges(original,row)})}
    else {summary.addedRows++;differences.push({...display,type:'added',changes:[{column:'원본에 없는 행',after:'추가'}]})}
  }
  for (const row of remaining) {summary.removedRows++;differences.push({sourceRow:row.sourceRow,type:'removed',changes:[{column:'붙여넣기에서 빠진 행',before:'원본에 있음'}]})}
  return {status:differences.length ? 'different':'matched',referenceFile:reference.fileName,referencePeriod:reference.period,summary,differences}
}
let references: SourceReference[] | undefined
export function compareSource(input: DataPasteInput, options: SourceComparisonOptions = {}): SourceComparison {
  references ??= SOURCE_REFERENCES_BROTLI ? JSON.parse(brotliDecompressSync(Buffer.from(SOURCE_REFERENCES_BROTLI,'base64')).toString('utf8')) as SourceReference[] : []
  const reference = references.find(reference => reference.kind === input.kind && reference.period === input.period)
  return reference ? compareSourceAgainstReference(input,reference,options) : unavailable('비교할 원본 자료가 없습니다.')
}
