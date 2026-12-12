import { useState, type FormEvent } from 'react'
import { useParams } from 'react-router-dom'
import { formatDate, daysFromToday, today } from '../../lib/dates'
import { Badge, Button, Card, Dialog, ErrorNote, Field, Input, PageHeader, Select, Table, Td, TextArea } from '../../ui/kit'
import { useEntities } from '../entities/api'
import {
  categories, documentCategories, docTypeGroups, docTypeLabel, docTypes, formatBytes, latestPath, MAX_BYTES, openFile, useAddDocument, useAddVersion, useArchiveDocument,
  useDocuments, useVersions, type DocumentRow,
} from './api'

const catLabel = (c: string) => categories.find(([k]) => k === c)?.[1] ?? c

export function Documents() {
  const { businessId } = useParams()
  const docs = useDocuments(businessId)
  const entities = useEntities()
  const [adding, setAdding] = useState(false)
  const [open, setOpen] = useState<DocumentRow | null>(null)
  const [filter, setFilter] = useState('')
  const [search, setSearch] = useState('')
  const [error, setError] = useState<unknown>(null)
  const now = today()
  const soon = daysFromToday(30)
  const list = (docs.data ?? []).filter((d) => (!filter || d.category === filter)
    && (!search || `${d.title} ${d.file_name ?? ''}`.toLowerCase().includes(search.toLowerCase())))
  const ename = (id: string) => entities.data?.find((e) => e.id === id)?.legal_name ?? ''

  async function download(d: DocumentRow) {
    setError(null)
    try {
      const v = await latestPath(d.id)
      if (v) await openFile(v.storage_path, v.file_name)
    } catch (e) { setError(e) }
  }

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Documents" subtitle="Stored privately. Each new upload becomes a new version, and earlier versions are kept. Receipts and bills are kept with their expenses, not here."
        actions={<Button onClick={() => setAdding(true)}>Upload document</Button>} />
      <Card actions={<div className="flex gap-2">
        <Input className="w-48" placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} />
        <Select className="w-48" value={filter} onChange={(e) => setFilter(e.target.value)} options={[['', 'All categories'], ...documentCategories]} />
      </div>}>
        <Table head={['Document', ...(businessId ? [] : ['Business']), 'Type', 'Dated', 'Expires', 'Versions', '']}
          empty={docs.isLoading ? 'Loading…' : list.length === 0 ? 'No documents yet. Start with formation papers and the EIN letter.' : undefined}>
          {list.map((d) => (
            <tr key={d.id}>
              <Td>
                <button className="text-left font-medium hover:text-accent" onClick={() => setOpen(d)}>{d.title}</button>
                {d.sensitive && <span className="ml-2"><Badge tone="attention">Sensitive</Badge></span>}
                <div className="text-xs text-muted">{d.file_name} {formatBytes(d.size_bytes)}</div>
              </Td>
              {!businessId && <Td>{ename(d.entity_id)}</Td>}
              <Td>{docTypeLabel(d.doc_type) ?? catLabel(d.category)}</Td>
              <Td className="whitespace-nowrap">{d.document_date ? formatDate(d.document_date) : '—'}</Td>
              <Td className={`whitespace-nowrap ${d.expires_on && d.expires_on < now ? 'text-problem font-medium' : d.expires_on && d.expires_on <= soon ? 'text-attention font-medium' : ''}`}>
                {d.expires_on ? formatDate(d.expires_on) : '—'}</Td>
              <Td className="tabular">{d.version_count}</Td>
              <Td className="text-right"><Button variant="secondary" disabled={!d.current_version_id} onClick={() => void download(d)}>Download</Button></Td>
            </tr>
          ))}
        </Table>
        <ErrorNote error={error} />
      </Card>
      {adding && <AddDocument defaultEntity={businessId} onClose={() => setAdding(false)} />}
      {open && <DocumentDetail doc={open} onClose={() => setOpen(null)} />}
    </div>
  )
}

function FileInput({ onFile }: { onFile: (f: File | null) => void }) {
  return <input type="file" required className="block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-accent-soft file:px-3 file:py-2 file:text-accent"
    onChange={(e) => onFile(e.target.files?.[0] ?? null)} />
}

function AddDocument({ defaultEntity, onClose }: { defaultEntity?: string; onClose: () => void }) {
  const entities = useEntities()
  const add = useAddDocument()
  const [f, setF] = useState({ entity: defaultEntity ?? '', title: '', docType: '', category: 'other', sensitive: false, documentDate: '', expiresOn: '', notes: '' })
  const [autoTitle, setAutoTitle] = useState(true)
  const pickType = (code: string) => {
    const t = docTypes.find((x) => x.code === code)
    setF((v) => ({ ...v, docType: code, category: t?.category ?? 'other', sensitive: t?.sensitive ?? v.sensitive,
      title: autoTitle && t && t.code !== 'other' ? t.label.replace(/\s*\(.*\)$/, '') : v.title }))
  }
  const [file, setFile] = useState<File | null>(null)
  const tooBig = !!file && file.size > MAX_BYTES

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!file || tooBig) return
    await add.mutateAsync({ entityId: f.entity, title: f.title.trim() || file.name, category: f.category, docType: f.docType || null, sensitive: f.sensitive,
      documentDate: f.documentDate || null, expiresOn: f.expiresOn || null, notes: f.notes.trim() || null, file })
    onClose()
  }

  return (
    <Dialog open title="Upload document" onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="What is it?">
          <select required value={f.docType} onChange={(e) => pickType(e.target.value)}
            className="w-full rounded-lg border border-line bg-page px-3 py-2 text-[0.95rem] outline-none focus:border-accent focus:bg-card">
            <option value="">Choose a document type…</option>
            {docTypeGroups.map((g) => (
              <optgroup key={g.group} label={g.group}>
                {g.types.map((t) => <option key={t.code} value={t.code}>{t.label}</option>)}
              </optgroup>
            ))}
          </select>
        </Field>
        <FileInput onFile={(x) => { setFile(x); if (x && !f.title) setF((v) => ({ ...v, title: x.name.replace(/\.[^.]+$/, '') })) }} />
        {tooBig && <p className="text-sm text-problem">This file is over 50 MB, the storage limit per file.</p>}
        <Field label="Business">
          <Select required value={f.entity} onChange={(e) => setF({ ...f, entity: e.target.value })}
            options={[['', 'Choose business'], ...(entities.data ?? []).map((x) => [x.id, x.legal_name] as const)]} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Title"><Input required value={f.title} onChange={(e) => { setAutoTitle(false); setF({ ...f, title: e.target.value }) }} /></Field>
          <Field label="Document date"><Input type="date" value={f.documentDate} onChange={(e) => setF({ ...f, documentDate: e.target.value })} /></Field>
        </div>
        <Field label="Expires" hint="Optional. You'll get a reminder 30 days before.">
          <Input type="date" value={f.expiresOn} onChange={(e) => setF({ ...f, expiresOn: e.target.value })} />
        </Field>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={f.sensitive} onChange={(e) => setF({ ...f, sensitive: e.target.checked })} />
          <span>Sensitive<span className="block text-muted">Tax returns, EIN letters, bank statements. Only accountant access and above can see it.</span></span>
        </label>
        <Field label="Notes"><TextArea value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} /></Field>
        <ErrorNote error={add.error} />
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={!file || tooBig || add.isPending}>{add.isPending ? 'Uploading…' : 'Upload'}</Button>
        </div>
      </form>
    </Dialog>
  )
}

function DocumentDetail({ doc, onClose }: { doc: DocumentRow; onClose: () => void }) {
  const versions = useVersions(doc.id)
  const addVersion = useAddVersion()
  const archive = useArchiveDocument()
  const [file, setFile] = useState<File | null>(null)
  const [error, setError] = useState<unknown>(null)

  return (
    <Dialog open title={doc.title} onClose={onClose}>
      <p className="mb-4 text-sm text-muted">{docTypeLabel(doc.doc_type) ?? catLabel(doc.category)}{doc.document_date && ` · dated ${formatDate(doc.document_date)}`}
        {doc.expires_on && ` · expires ${formatDate(doc.expires_on)}`}</p>
      {doc.notes && <p className="mb-4 whitespace-pre-wrap text-sm">{doc.notes}</p>}
      <h3 className="mb-2 text-sm font-medium">Versions</h3>
      <ul className="mb-5 divide-y divide-line rounded-xl border border-line text-sm">
        {(versions.data ?? []).map((v) => (
          <li key={v.id} className="flex items-center justify-between px-3 py-2">
            <span><span className="font-medium">v{v.version_no}</span> {v.file_name}
              <span className="text-muted"> · {formatBytes(v.size_bytes)} · {formatDate(v.uploaded_at.slice(0, 10))}</span></span>
            <Button variant="quiet" onClick={() => { setError(null); openFile(v.storage_path, v.file_name).catch(setError) }}>Download</Button>
          </li>
        ))}
      </ul>
      <form className="space-y-3" onSubmit={async (e) => {
        e.preventDefault()
        if (!file) return
        await addVersion.mutateAsync({ entityId: doc.entity_id, documentId: doc.id, file })
        setFile(null)
        ;(e.target as HTMLFormElement).reset()
      }}>
        <h3 className="text-sm font-medium">Upload a new version</h3>
        <FileInput onFile={setFile} />
        <ErrorNote error={addVersion.error ?? error ?? archive.error} />
        <div className="flex justify-between">
          <Button type="button" variant="quiet" disabled={archive.isPending}
            onClick={async () => { if (confirm('Archive this document? It is hidden from lists, and its files are kept.')) { await archive.mutateAsync(doc.id); onClose() } }}>
            Archive
          </Button>
          <Button type="submit" disabled={!file || (file?.size ?? 0) > MAX_BYTES || addVersion.isPending}>{addVersion.isPending ? 'Uploading…' : 'Upload version'}</Button>
        </div>
      </form>
    </Dialog>
  )
}
