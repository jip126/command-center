import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { db, unwrap } from '../../lib/supabase'

export type DocumentRow = {
  id: string; entity_id: string; title: string; category: string; sensitive: boolean
  document_date: string | null; expires_on: string | null; notes: string | null; archived_at: string | null
  created_at: string; doc_type: string | null; current_version_id: string | null; version_no: number | null; file_name: string | null
  mime_type: string | null; size_bytes: number | null; uploaded_at: string | null; version_count: number
}
export type DocumentVersion = {
  id: string; version_no: number; storage_path: string; file_name: string; size_bytes: number; uploaded_at: string
}

export const categories = [
  ['formation', 'Formation'], ['operating_agreement', 'Operating agreement'], ['tax', 'Tax'],
  ['registration', 'Registration'], ['license', 'License or permit'], ['insurance', 'Insurance'],
  ['contract', 'Contract'], ['bank', 'Bank'], ['receipt', 'Receipt'], ['invoice', 'Invoice'],
  ['legal', 'Legal'], ['other', 'Other'],
] as const

// Specific document types. Picking one fills in the category (and title), and some
// check off their setup step when uploaded.
export type DocType = { code: string; label: string; category: string; sensitive?: boolean }
export const docTypeGroups: { group: string; types: DocType[] }[] = [
  { group: 'Formation', types: [
    { code: 'articles_of_organization', label: 'Articles of Organization (LLC)', category: 'formation' },
    { code: 'articles_of_incorporation', label: 'Articles of Incorporation (corporation)', category: 'formation' },
    { code: 'certificate_of_formation', label: 'Certificate of formation or state filing receipt', category: 'formation' },
    { code: 'operating_agreement', label: 'Operating Agreement', category: 'operating_agreement' },
    { code: 'bylaws', label: 'Bylaws', category: 'formation' },
    { code: 'organizational_resolutions', label: 'Organizational minutes or resolutions', category: 'formation' },
    { code: 'registered_agent', label: 'Registered agent appointment', category: 'formation' },
    { code: 'name_reservation', label: 'Name reservation', category: 'formation' },
    { code: 'dba_filing', label: 'DBA or assumed name filing', category: 'registration' },
    { code: 'foreign_qualification', label: 'Registration to do business in another state', category: 'registration' },
  ] },
  { group: 'Tax', types: [
    { code: 'ein_letter', label: 'EIN confirmation letter (IRS CP 575)', category: 'tax', sensitive: true },
    { code: 'tax_election', label: 'Tax election (for example Form 2553 or 8832)', category: 'tax', sensitive: true },
    { code: 'state_tax_registration', label: 'State tax registration', category: 'tax' },
    { code: 'sales_tax_permit', label: 'Sales tax permit', category: 'tax' },
    { code: 'tax_return', label: 'Tax return', category: 'tax', sensitive: true },
  ] },
  { group: 'Keeping in good standing', types: [
    { code: 'annual_report', label: 'Annual report filing', category: 'registration' },
    { code: 'good_standing', label: 'Certificate of good standing', category: 'registration' },
    { code: 'business_license', label: 'Business license or permit', category: 'license' },
    { code: 'amendment', label: 'Amendment to formation documents', category: 'formation' },
  ] },
  { group: 'Banking and credit', types: [
    { code: 'bank_account', label: 'Bank account opening documents', category: 'bank', sensitive: true },
    { code: 'bank_statement', label: 'Bank statement', category: 'bank', sensitive: true },
    { code: 'duns', label: 'DUNS number confirmation', category: 'legal' },
  ] },
  { group: 'Other', types: [
    { code: 'insurance_policy', label: 'Insurance policy', category: 'insurance' },
    { code: 'contract', label: 'Contract or agreement', category: 'contract' },
    { code: 'trademark', label: 'Trademark or copyright filing', category: 'legal' },
    { code: 'invoice', label: 'Invoice', category: 'invoice' },
    { code: 'other', label: 'Other', category: 'other' },
  ] },
]
export const docTypes = docTypeGroups.flatMap((g) => g.types)
export const docTypeLabel = (code: string | null) => docTypes.find((t) => t.code === code)?.label ?? null

export const MAX_BYTES = 50 * 1024 * 1024

/** Receipts and bills are kept with their expenses, so Documents lists only the business's important papers. */
export const documentCategories = categories.filter(([k]) => k !== 'receipt')

export const useDocuments = (entityId?: string) =>
  useQuery({
    queryKey: ['documents', entityId ?? 'all'],
    queryFn: () => {
      let q = db().from('document_list').select('*').is('archived_at', null).neq('category', 'receipt')
      if (entityId) q = q.eq('entity_id', entityId)
      return unwrap<DocumentRow[]>(q.order('updated_at', { ascending: false }))
    },
  })

export const useVersions = (documentId: string) =>
  useQuery({
    queryKey: ['document_versions', documentId],
    queryFn: () => unwrap<DocumentVersion[]>(db().from('document_versions')
      .select('id, version_no, storage_path, file_name, size_bytes, uploaded_at')
      .eq('document_id', documentId).order('version_no', { ascending: false })),
  })

async function fileSha256(file: File): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

const safeName = (name: string) => name.replace(/[^\w.\- ]+/g, '_').replace(/\s+/g, ' ').trim().slice(0, 120) || 'file'

/** Uploads a file as the next version of a document. */
export async function uploadVersion(entityId: string, documentId: string, file: File) {
  if (file.size > MAX_BYTES) throw new Error('Files can be at most 50 MB.')
  const path = `${entityId}/${documentId}/${crypto.randomUUID()}/${safeName(file.name)}`
  const sha = await fileSha256(file)
  const { error } = await db().storage.from('documents').upload(path, file, { contentType: file.type || undefined, upsert: false })
  if (error) throw new Error(error.message)
  await unwrap(db().rpc('add_document_version', {
    p_document: documentId, p_storage_path: path, p_file_name: file.name, p_mime_type: file.type || null,
    p_size_bytes: file.size, p_sha256: sha,
  }))
}

export function useAddDocument() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (v: { entityId: string; title: string; category: string; docType: string | null; sensitive: boolean; documentDate: string | null; expiresOn: string | null; notes: string | null; file: File }) => {
      const id = await unwrap<string>(db().rpc('create_document', {
        p_entity: v.entityId, p_title: v.title, p_category: v.category, p_sensitive: v.sensitive,
        p_document_date: v.documentDate, p_expires_on: v.expiresOn, p_notes: v.notes, p_doc_type: v.docType,
      }))
      await uploadVersion(v.entityId, id, v.file)
      return id
    },
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['documents'] }); void qc.invalidateQueries({ queryKey: ['tasks'] }) },
  })
}

export function useAddVersion() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { entityId: string; documentId: string; file: File }) => uploadVersion(v.entityId, v.documentId, v.file),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['documents'] }); void qc.invalidateQueries({ queryKey: ['document_versions'] }) },
  })
}

export function useArchiveDocument() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => unwrap(db().from('documents').update({ archived_at: new Date().toISOString() }).eq('id', id)),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['documents'] }),
  })
}

/** Opens a short-lived (60 second) signed link to download a stored file. */
export async function openFile(path: string, fileName: string) {
  const { data, error } = await db().storage.from('documents').createSignedUrl(path, 60, { download: fileName })
  if (error) throw new Error(error.message)
  window.open(data.signedUrl, '_blank', 'noopener')
}

export async function latestPath(documentId: string) {
  const rows = await unwrap<{ storage_path: string; file_name: string }[]>(db().from('document_versions')
    .select('storage_path, file_name').eq('document_id', documentId).order('version_no', { ascending: false }).limit(1))
  return rows[0]
}

export function formatBytes(n: number | null) {
  if (n == null) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

/** Stores a receipt file as a document of the business and attaches it to one or more of its expenses. */
export async function saveReceipt(entityId: string, expenseDetailId: string | string[], file: File, title: string, date: string | null) {
  const id = await unwrap<string>(db().rpc('create_document', {
    p_entity: entityId, p_title: title, p_category: 'receipt', p_sensitive: false, p_document_date: date, p_expires_on: null, p_notes: null,
  }))
  await uploadVersion(entityId, id, file)
  for (const d of Array.isArray(expenseDetailId) ? expenseDetailId : [expenseDetailId]) {
    await unwrap(db().rpc('attach_receipt', { p_detail: d, p_document: id }))
  }
  return id
}

/** Opens the latest file of a document (a receipt or bill) in a new tab. */
export async function openDocument(documentId: string) {
  const v = await latestPath(documentId)
  if (v) await openFile(v.storage_path, v.file_name)
}

export type UnattachedReceipt = { id: string; entity_id: string; title: string; document_date: string | null; created_at: string }

/** Receipts stored for a business that are not on any expense yet. */
export const useUnattachedReceipts = (entityId?: string) =>
  useQuery({
    queryKey: ['documents', 'unattached', entityId ?? 'all'],
    queryFn: () => {
      let q = db().from('unattached_receipts').select('*')
      if (entityId) q = q.eq('entity_id', entityId)
      return unwrap<UnattachedReceipt[]>(q.order('created_at', { ascending: false }))
    },
  })

export function useAttachReceipt() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { detailId: string; documentId: string }) => unwrap(db().rpc('attach_receipt', { p_detail: v.detailId, p_document: v.documentId })),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['documents'] }); void qc.invalidateQueries({ queryKey: ['expenses'] }) },
  })
}
