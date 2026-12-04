// Read-only access to the Firestore `airdrops` collection through Firestore's REST API.
// Only GET requests are made: this module cannot write to or delete from Firestore.
// The REST API keeps integers exact (`integerValue` is a decimal string), unlike the JS SDK.

/** A Firestore REST value (https://firebase.google.com/docs/firestore/reference/rest/v1/Value). */
export interface FsValue {
  nullValue?: null
  booleanValue?: boolean
  integerValue?: string
  doubleValue?: number
  stringValue?: string
  timestampValue?: string
  mapValue?: { fields?: Record<string, FsValue> }
  arrayValue?: { values?: FsValue[] }
}

/** A Firestore REST document, as listed by the API and as stored in an export file. */
export interface FsDocument {
  name: string
  fields?: Record<string, FsValue>
  createTime?: string
  updateTime?: string
}

/** Decoded value: integers become bigint (exact), doubles stay numbers. */
export type Decoded = null | boolean | bigint | number | string | Decoded[] | { [key: string]: Decoded }

export const decodeValue = (v: FsValue): Decoded => {
  if (v.integerValue !== undefined) return BigInt(v.integerValue)
  if (v.doubleValue !== undefined) return Number(v.doubleValue)
  if (v.stringValue !== undefined) return v.stringValue
  if (v.booleanValue !== undefined) return v.booleanValue
  if (v.timestampValue !== undefined) return v.timestampValue
  if (v.mapValue !== undefined) return decodeFields(v.mapValue.fields)
  if (v.arrayValue !== undefined) return (v.arrayValue.values ?? []).map(decodeValue)
  return null
}

export const decodeFields = (fields: Record<string, FsValue> | undefined): { [key: string]: Decoded } =>
  Object.fromEntries(Object.entries(fields ?? {}).map(([k, v]) => [k, decodeValue(v)]))

/** The document id: the last segment of its resource name. */
export const docId = (doc: FsDocument) => doc.name.slice(doc.name.lastIndexOf('/') + 1)

export interface SourceDoc {
  id: string
  data: { [key: string]: Decoded }
}

export const decodeDocuments = (docs: FsDocument[]): SourceDoc[] =>
  docs.map((doc) => ({ id: docId(doc), data: decodeFields(doc.fields) }))

/** Lists every document of a collection (all pages). */
export const listCollection = async (opts: {
  projectId: string
  apiKey: string
  collection: string
  pageSize?: number
  fetchImpl?: typeof fetch
}): Promise<FsDocument[]> => {
  const { projectId, apiKey, collection, pageSize = 100, fetchImpl = fetch } = opts
  const base = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents/${encodeURIComponent(collection)}`
  const docs: FsDocument[] = []
  let pageToken = ''

  do {
    const params = new URLSearchParams({ pageSize: String(pageSize), key: apiKey })
    if (pageToken) params.set('pageToken', pageToken)

    const res = await fetchImpl(`${base}?${params}`, { method: 'GET' })
    if (!res.ok) throw new Error(`Firestore list ${collection} failed: ${res.status} ${await res.text()}`)

    const body = (await res.json()) as { documents?: FsDocument[]; nextPageToken?: string }
    docs.push(...(body.documents ?? []))
    pageToken = body.nextPageToken ?? ''
  } while (pageToken)

  return docs
}
