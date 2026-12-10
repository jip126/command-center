import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { db, unwrap } from '../../lib/supabase'

export type DocumentRow = {
  id: string; entity_id: string; title: string; category: string; sensitive: boolean
  document_date: string | null; expires_on: string | null; notes: string | null; archived_at: string | null
  created_at: string; current_version_id: string | null; version_no: number | null; file_name: string | null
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

export const MAX_BYTES = 50 * 1024 * 1024

export const useDocuments = (entityId?: string) =>
  useQuery({
    queryKey: ['documents', entityId ?? 'all'],
    queryFn: () => {
      let q = db().from('document_list').select('*').is('archived_at', null)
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
    mutationFn: async (v: { entityId: string; title: string; category: string; sensitive: boolean; documentDate: string | null; expiresOn: string | null; notes: string | null; file: File }) => {
      const id = await unwrap<string>(db().rpc('create_document', {
        p_entity: v.entityId, p_title: v.title, p_category: v.category, p_sensitive: v.sensitive,
        p_document_date: v.documentDate, p_expires_on: v.expiresOn, p_notes: v.notes,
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
