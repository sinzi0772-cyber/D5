import assert from 'node:assert/strict'
import { brotliDecompressSync } from 'node:zlib'
import type { DataPasteInput } from '../src/lib/dataPasteTypes'
import { customerIdentityKey } from '../src/lib/salesRaw'
import { compareSource, compareSourceAgainstReference, createSourceReference } from '../server/raw-import/source-comparison'
import { SOURCE_REFERENCES_BROTLI } from '../server/raw-import/source-references.generated'
const headers = ['주문번호','라인','주문일자','구매고객명','구매고객휴대폰번호','판매금액','판매경로1','판매경로2','주문상태','LGE배송요청일','주소','관리메모']
const cells = ['PRIVATE_ORDER_SENTINEL_123','1','2026-11-07 00:00:00','김가나','01012341111','1000000','고객인증서비스(웨딩)','웨딩박람회(내부)','예약','2026-12-04','PRIVATE_ADDRESS_SENTINEL','PRIVATE_MEMO_SENTINEL']
const other = [...cells];other[0]='PRIVATE_FOREIGN_ORDER_SENTINEL';other[3]='박가나';other[4]='01012342222';other[5]='7777777'
const quote = (value: string) => /[\t\r\n"]/ .test(value) ? '"' + value.replaceAll('"','""') + '"' : value
const input = (rows: string[][], kind: DataPasteInput['kind']='lumpSum', columns=headers): DataPasteInput => ({kind,period:'2026-11',scope:'detected-month',text:[columns,...rows].map(row=>row.map(quote).join('\t')).join('\r\n')})
const reference = createSourceReference({kind:'lumpSum',period:'2026-11',fileName:'synthetic-original.xls',fileHash:'a'.repeat(64),headers,rows:[{fields:cells,sourceRow:2},{fields:other,sourceRow:3}]})
const original=JSON.stringify(reference)
assert.equal(compareSourceAgainstReference(input([cells,other]),reference).status,'matched')
assert.equal(compareSourceAgainstReference(input([other,cells]),reference).summary.matchedRows,2,'Row reordering is not a source difference')
const formatted=[...cells];formatted[2]='2026/11/7';formatted[5]='1,000,000원';formatted[9]='2026.12.04 00:00:00'
assert.equal(compareSourceAgainstReference(input([formatted,other]),reference).status,'matched','Typed number/date formatting is equivalent')
for(const [index,value] of [[5,'2000000'],[6,'오픈'],[7,'군인(웨딩)'],[8,'취소됨'],[9,'2026-12-05']] as const){
 const changed=[...cells];changed[index]=value
 const result=compareSourceAgainstReference(input([changed,other]),reference)
 assert.equal(result.status,'different');assert.equal(result.summary.changedRows,1);assert.equal(result.summary.matchedRows,1)
 assert.deepEqual(result.differences[0].changes.map(change=>change.column),[headers[index]])
 assert.equal(result.differences[0].changes[0].before,reference.rows[0].safeCells[headers[index]])
}
const privateChange=[...cells];privateChange[11]='CHANGED_PRIVATE_MEMO'
const privateResult=compareSourceAgainstReference(input([privateChange,other]),reference)
assert.deepEqual(privateResult.differences[0].changes,[{column:'기타 원본 항목',before:'변경 전',after:'변경 후'}])
assert(!JSON.stringify(privateResult).includes('CHANGED_PRIVATE_MEMO'))
const both=[...privateChange];both[5]='2000000'
assert.deepEqual(compareSourceAgainstReference(input([both,other]),reference).differences[0].changes.map(change=>change.column),['판매금액','기타 원본 항목'])
const removed=compareSourceAgainstReference(input([cells]),reference)
assert.equal(removed.summary.removedRows,1);assert.deepEqual(removed.differences[0],{sourceRow:3,type:'removed',changes:[{column:'붙여넣기에서 빠진 행',before:'원본에 있음'}]})
const duplicate=compareSourceAgainstReference(input([cells,other,cells]),reference)
assert.equal(duplicate.summary.matchedRows,2);assert.equal(duplicate.summary.addedRows,1,'Duplicate multiplicity is retained rather than silently deduplicated')
const duplicateReference=createSourceReference({kind:'lumpSum',period:'2026-11',fileName:'duplicates.xls',fileHash:'b'.repeat(64),headers,rows:[{fields:cells,sourceRow:2},{fields:cells,sourceRow:3}]})
assert.equal(compareSourceAgainstReference(input([cells]),duplicateReference).summary.removedRows,1)
const canceled=[...cells];canceled[8]='취소됨'
const canceledReference=createSourceReference({kind:'lumpSum',period:'2026-11',fileName:'canceled.xls',fileHash:'c'.repeat(64),headers,rows:[{fields:canceled,sourceRow:2}]})
assert.equal(compareSourceAgainstReference(input([canceled]),canceledReference).summary.matchedRows,1,'Canceled rows remain in source comparison')
const scope={allowedIdentities:new Set([customerIdentityKey(cells[3],cells[4])])}
const scoped=compareSourceAgainstReference(input([cells]),reference,scope)
assert.equal(scoped.status,'matched');assert.deepEqual(scoped.summary,{matchedRows:1,changedRows:0,addedRows:0,removedRows:0,totalRows:1})
assert(!JSON.stringify(scoped).includes('7777777'),'A missing foreign row does not disclose its prior amount')
assert.equal(compareSourceAgainstReference(input([cells]),reference,{allowedIdentities:new Set()}).status,'unavailable')
assert.equal(compareSourceAgainstReference(input([cells]),reference,{allowedIdentities:new Set(['unrepresented|9999'])}).status,'unavailable')
assert.equal(compareSourceAgainstReference({...input([cells]),period:'2026-12'},reference).status,'unavailable')
assert.equal(compareSourceAgainstReference(input([cells],'lumpSum',headers.slice(1)),reference).status,'invalid')
assert.equal(compareSourceAgainstReference({...input([cells]),text:'"unterminated'},reference).status,'invalid')
assert.equal(JSON.stringify(reference),original,'Comparison never mutates source references')
for(const forbidden of [cells[0],cells[3],cells[4],cells[10],cells[11],other[0],other[3],other[4]])assert(!original.includes(forbidden),'No private original values stored')
assert.deepEqual(Object.keys(reference.rows[0]).sort(),['identityHash','keyHash','otherHash','rowHash','safeCells','sourceRow'].sort())
const blank=[...cells];blank[5]=''
assert.equal(compareSourceAgainstReference(input([blank,other]),reference).differences[0].changes[0].after,'','Blank and zero remain distinct')
const appointmentHeaders=['등록지점','입력일자','약속일자','약속 유형','약속 고객명','전화번호','상담예약 번호','약속 상태','약속내용','','']
const appointment=['D5','2026-11-07','2026-11-08','상담예약','김가나','01012341111','','완료','PRIVATE_APPOINTMENT_MEMO','','']
const appointmentReference=createSourceReference({kind:'appointments',period:'2026-11',fileName:'appointments.xls',fileHash:'d'.repeat(64),headers:appointmentHeaders,rows:[{fields:appointment,sourceRow:2},{fields:appointment,sourceRow:3}]})
assert.equal(compareSourceAgainstReference(input([appointment,appointment],'appointments',appointmentHeaders),appointmentReference).summary.matchedRows,2)
const appointmentChanged=[...appointment];appointmentChanged[2]='2026-11-09'
assert.deepEqual(compareSourceAgainstReference(input([appointmentChanged,appointment],'appointments',appointmentHeaders),appointmentReference).differences[0].changes.map(change=>change.column),['약속일자'])
if(SOURCE_REFERENCES_BROTLI){
 const manifests=JSON.parse(brotliDecompressSync(Buffer.from(SOURCE_REFERENCES_BROTLI,'base64')).toString('utf8'))
 assert.deepEqual(manifests.map((manifest:{rows:unknown[]})=>manifest.rows.length),[4513,1760,418])
 for(const manifest of manifests){assert.equal(manifest.version,1);assert.equal(manifest.fileHash.length,64);for(const row of manifest.rows)assert.deepEqual(Object.keys(row).sort(),['sourceRow','keyHash','rowHash','otherHash','identityHash','safeCells'].filter(key=>key!=='identityHash'||row.identityHash).sort())}
 assert.equal(compareSource({...input([cells]),period:'2027-01'}).status,'unavailable')
}
console.log('Source comparison: original rows, safe field differences, generic private changes, ordering/duplicates, canceled rows, scope, formatting and privacy passed')
