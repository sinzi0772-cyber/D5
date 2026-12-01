import { accountAccessError } from '../../src/lib/accountAccess'

const root = 'projects/d5-partner-desk/databases/(default)/documents'
const endpoint = 'https://firestore.googleapis.com/v1/' + root
const maxLeads = 3000

type Data = Record<string, unknown>
type Value = Record<string, unknown>
type Fields = Record<string, Value>
export type RawImportDocument = { id: string; data: Data; updateTime: string }
export type RawImportActor = { uid: string; employeeNo: string; role: string }
export const APPOINTMENT_CREATE_FIELDS = ['registeredAt', 'customerName', 'phoneLast4', 'gender', 'visitScheduledDate', 'deliveryScheduledDate', 'appointmentType', 'appointmentSourceId', 'partnerName', 'billToCode', 'lgeSubchannel', 'manager', 'managerEmployeeNo', 'plannerName', 'status', 'visitState', 'purchaseType', 'purchaseAmount', 'lumpSumAmount', 'subscriptionAmount', 'note', 'memoHistory', 'createdBy', 'createdAt', 'updatedBy', 'updatedAt'] as const
export interface RawImportTransaction {
  getProfile(uid: string): Promise<Data | null>
  listLeads(): Promise<RawImportDocument[]>
  getLead(id: string): Promise<Data | null>
  getImport(id: string): Promise<Data | null>
  getPublication(id: string): Promise<Data | null>
  updateLead(id: string, fields: Data): void
  createLead(id: string, fields: Data): void
  setPublication(id: string, data: Data): void
  createImport(id: string, data: Data): void
}
export interface RawImportStore { transaction<T>(work: (tx: RawImportTransaction) => Promise<T>): Promise<T> }
export class RawImportStoreError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); this.name = 'RawImportStoreError' }
}
const isRecord = (value: unknown): value is Data => value !== null && typeof value === 'object' && !Array.isArray(value)
const malformed = (): never => { throw new RawImportStoreError(502, 'INVALID_FIRESTORE_RESPONSE') }
function nameFor(collection: string, id: string) {
  if (!/^[A-Za-z0-9_-]{1,200}$/.test(id)) throw new RawImportStoreError(400, 'INVALID_DOCUMENT_ID')
  return root + '/' + collection + '/' + id
}

// Retain original Firestore values on existing containers to avoid changing
// historical unknown fields and wire types when replacing one RAW period map.
function codecFor() {
  const originals = new WeakMap<object, Value>()
  const decodeFields = (fields: Fields = {}): Data => Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decode(value)]))
  function decode(value: Value): unknown {
    if ('nullValue' in value) return null
    if ('stringValue' in value) return value.stringValue
    if ('booleanValue' in value) return value.booleanValue
    if ('integerValue' in value || 'doubleValue' in value) return Number(value.integerValue ?? value.doubleValue)
    let decoded: object
    if ('mapValue' in value) decoded = decodeFields((value.mapValue as { fields?: Fields }).fields)
    else if ('arrayValue' in value) decoded = ((value.arrayValue as { values?: Value[] }).values ?? []).map(decode)
    else decoded = { originalFirestoreValue: value }
    originals.set(decoded, value)
    return decoded
  }
  const encodeFields = (data: Data): Fields => Object.fromEntries(Object.entries(data).map(([key, value]) => [key, encode(value)]))
  function encode(value: unknown): Value {
    if (value === null) return { nullValue: null }
    if (typeof value === 'string') return { stringValue: value }
    if (typeof value === 'boolean') return { booleanValue: value }
    if (typeof value === 'number' && Number.isFinite(value)) return Number.isSafeInteger(value) ? { integerValue: String(value) } : { doubleValue: value }
    if (value && typeof value === 'object') {
      const original = originals.get(value)
      if (original) return original
      if (Array.isArray(value)) return { arrayValue: { values: value.map(encode) } }
      if (isRecord(value)) return { mapValue: { fields: encodeFields(value) } }
    }
    throw new RawImportStoreError(400, 'UNSUPPORTED_FIELD_VALUE')
  }
  return { decodeFields, encodeFields }
}

export function isRawImportProfile(profile: Data | null, employeeNo: string): profile is Data & { role: string } {
  return !!profile && typeof profile.role === 'string' && ['admin', 'store_manager', 'assistant_manager', 'manager'].includes(profile.role)
    && !profile.mustChangePassword && accountAccessError(employeeNo, profile) === null
}

export function createRawImportStore(token: string, fetchImpl: typeof fetch = fetch): RawImportStore {
  const codec = codecFor()
  async function request(suffix: string, body: Data): Promise<unknown> {
    const result = await fetchImpl(endpoint + suffix, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(12_000) })
    let data: unknown
    try { data = await result.json() } catch { if (result.ok) return malformed() }
    if (!result.ok) {
      const error = isRecord(data) && isRecord(data.error) ? data.error : null
      const code = typeof error?.status === 'string' && /^[A-Z_]+$/.test(error.status) ? error.status : 'FIRESTORE_REQUEST_FAILED'
      throw new RawImportStoreError(result.status, code)
    }
    return data
  }
  function parseDocument(value: unknown, expectedName: string): RawImportDocument {
    if (!isRecord(value) || value.name !== expectedName || typeof value.updateTime !== 'string'
      || value.fields !== undefined && !isRecord(value.fields)) return malformed()
    return { id: expectedName.split('/').at(-1)!, updateTime: value.updateTime, data: codec.decodeFields(value.fields as Fields | undefined) }
  }
  async function transaction<T>(work: (tx: RawImportTransaction) => Promise<T>): Promise<T> {
    let previous: string | undefined
    for (let attempt = 0; attempt < 3; attempt++) {
      let transactionId: string | undefined
      try {
        const begin = await request(':beginTransaction', { options: { readWrite: previous ? { retryTransaction: previous } : {} } })
        if (!isRecord(begin) || typeof begin.transaction !== 'string' || !begin.transaction) return malformed()
        transactionId = begin.transaction
        const reads = new Map<string, RawImportDocument | null>()
        const writes = new Map<string, Data>()
        const assertReading = () => { if (writes.size) throw new RawImportStoreError(500, 'READ_AFTER_WRITE') }
        async function read(collection: string, id: string) {
          assertReading()
          const name = nameFor(collection, id)
          if (!reads.has(name)) {
            const result = await request(':batchGet', { documents: [name], transaction: transactionId })
            if (!Array.isArray(result) || result.length !== 1 || !isRecord(result[0])) return malformed()
            reads.set(name, result[0].missing === name && result[0].found === undefined ? null : parseDocument(result[0].found, name))
          }
          return reads.get(name)?.data ?? null
        }
        async function listLeads() {
          assertReading()
          const result = await request(':runQuery', { structuredQuery: { from: [{ collectionId: 'referrals' }], limit: maxLeads + 1 }, transaction: transactionId })
          if (!Array.isArray(result)) return malformed()
          const found: RawImportDocument[] = []
          const seen = new Set<string>()
          for (const row of result) {
            if (!isRecord(row) || row.skippedResults) return malformed()
            if (row.document === undefined) continue
            const document = row.document as Data
            if (typeof document.name !== 'string' || !document.name.startsWith(root + '/referrals/')) return malformed()
            const id = document.name.slice((root + '/referrals/').length)
            if (nameFor('referrals', id) !== document.name || seen.has(id)) return malformed()
            seen.add(id)
            const parsed = parseDocument(document, document.name)
            reads.set(document.name, parsed); found.push(parsed)
          }
          if (found.length > maxLeads) throw new RawImportStoreError(413, 'IMPORT_TOO_MANY_CUSTOMERS')
          return found
        }
        function stage(collection: string, id: string, data: Data, createOnly = false) {
          const name = nameFor(collection, id), previous = reads.get(name)
          if (previous === undefined || writes.has(name)) throw new RawImportStoreError(500, 'INVALID_WRITE_ORDER')
          if (createOnly && previous) throw new RawImportStoreError(409, 'DOCUMENT_CHANGED')
          const fieldPaths = Object.keys(data)
          if (!fieldPaths.length || fieldPaths.some(key => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))) throw new RawImportStoreError(500, 'INVALID_WRITE_MASK')
          if (collection === 'referrals') {
            const allowed = createOnly ? APPOINTMENT_CREATE_FIELDS : ['salesRawPeriods', 'subscriptionRawPeriods', 'updatedAt', 'lumpSumAmount', 'subscriptionAmount', 'purchaseAmount', 'purchaseType', 'appointmentSourceId', 'appointmentType', 'visitScheduledDate']
            if (!createOnly && !previous || fieldPaths.some(key => !(allowed as readonly string[]).includes(key))) throw new RawImportStoreError(500, 'INVALID_RAW_WRITE')
          }
          writes.set(name, { update: { name, fields: codec.encodeFields(data) }, ...(previous ? { updateMask: { fieldPaths } } : {}),
            currentDocument: previous ? { updateTime: previous.updateTime } : { exists: false } })
        }
        const outcome = await work({ getProfile: uid => read('profiles', uid), listLeads, getLead: id => read('referrals', id),
          getImport: id => read('rawImports', id), getPublication: id => read('partnerViews', id),
          updateLead: (id, fields) => stage('referrals', id, fields), createLead: (id, fields) => stage('referrals', id, fields, true), setPublication: (id, data) => stage('partnerViews', id, data),
          createImport: (id, data) => stage('rawImports', id, data, true) })
        if (!writes.size) { await request(':rollback', { transaction: transactionId }).catch(() => undefined); return outcome }
        if (writes.size > 480) throw new RawImportStoreError(413, 'IMPORT_TOO_MANY_CHANGES')
        const commit = await request(':commit', { transaction: transactionId, writes: [...writes.values()] })
        if (!isRecord(commit) || !Array.isArray(commit.writeResults) || commit.writeResults.length !== writes.size) return malformed()
        return outcome
      } catch (error) {
        const retry = error instanceof RawImportStoreError && error.code === 'ABORTED' && attempt < 2
        if (transactionId) await request(':rollback', { transaction: transactionId }).catch(() => undefined)
        if (!retry) throw error
        previous = transactionId
        await new Promise(resolve => setTimeout(resolve, 50 * (attempt + 1)))
      }
    }
    throw new RawImportStoreError(409, 'ABORTED')
  }
  return { transaction }
}
