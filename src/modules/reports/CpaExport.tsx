import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { formatDate } from '../../lib/dates'
import { db, unwrap } from '../../lib/supabase'
import { Badge, Button, Card, ErrorNote, PageHeader, Table, Td } from '../../ui/kit'
import { useEntities, useEntityTypes } from '../entities/api'
import { useProducts } from '../spending/api'
import { useExportLog } from './api'
import { buildCpaPackage } from './cpaPackage'
import { saveBytes } from './download'
import { PeriodPicker } from './Reports'
import { range, type Preset } from './period'

const formatLabels = { pdf: 'PDF statements', xlsx: 'Excel workbook', csv: 'CSV files' } as const
type Format = keyof typeof formatLabels

export function CpaExport() {
  const qc = useQueryClient()
  const entities = useEntities()
  const types = useEntityTypes()
  const products = useProducts()
  const log = useExportLog()
  const [picked, setPicked] = useState<Set<string> | null>(null)
  const [period, setPeriod] = useState<{ preset: Preset; from: string; to: string }>({ preset: 'last_year', ...range('last_year') })
  const [formats, setFormats] = useState<Set<Format>>(new Set(['pdf', 'xlsx', 'csv']))
  const [includeEin, setIncludeEin] = useState(false)
  const [includeDocuments, setIncludeDocuments] = useState(false)
  const [progress, setProgress] = useState('')
  const [result, setResult] = useState<string[] | null>(null)
  const [error, setError] = useState<unknown>(null)
  const all = entities.data ?? []
  const selected = picked ?? new Set(all.map((e) => e.id))
  const ename = (id: string) => all.find((e) => e.id === id)?.legal_name ?? 'Unknown'
  const toggle = <T,>(s: Set<T>, v: T) => { const n = new Set(s); if (n.has(v)) n.delete(v); else n.add(v); return n }

  async function build() {
    setError(null)
    setResult(null)
    try {
      const chosen = all.filter((e) => selected.has(e.id))
      const out = await buildCpaPackage({
        entities: chosen, types: types.data ?? [], period: { from: period.from, to: period.to }, formats: [...formats],
        includeEin, includeDocuments, productName: (id) => products.data?.find((p) => p.id === id)?.name ?? '',
        onProgress: setProgress,
      })
      await unwrap(db().from('cpa_exports').insert({
        entity_ids: chosen.map((e) => e.id), period_from: period.from, period_to: period.to, formats: [...formats],
        included_ein: includeEin, included_documents: includeDocuments, file_name: out.fileName,
      }))
      saveBytes(out.bytes, out.fileName, 'application/zip')
      setResult(out.warnings)
      void qc.invalidateQueries({ queryKey: ['cpa_exports'] })
    } catch (e) {
      setError(e)
    } finally {
      setProgress('')
    }
  }

  const ready = selected.size > 0 && formats.size > 0 && period.from <= period.to && !progress

  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="CPA Export Center" subtitle="One download with each business's statements and detail, ready to send to your accountant." />
      <Card>
        <div className="space-y-6">
          <section>
            <h3 className="mb-2 text-sm font-medium">Businesses</h3>
            <div className="flex flex-wrap gap-2">
              {all.map((e) => (
                <label key={e.id} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm ${selected.has(e.id) ? 'border-accent bg-accent-soft' : 'border-line'}`}>
                  <input type="checkbox" checked={selected.has(e.id)} onChange={() => setPicked(toggle(selected, e.id))} />
                  {e.legal_name}
                </label>
              ))}
            </div>
          </section>
          <section>
            <h3 className="mb-2 text-sm font-medium">Period</h3>
            <PeriodPicker value={period} onChange={setPeriod} />
          </section>
          <section>
            <h3 className="mb-2 text-sm font-medium">Formats</h3>
            <div className="flex flex-wrap gap-4 text-sm">
              {(Object.keys(formatLabels) as Format[]).map((f) => (
                <label key={f} className="flex items-center gap-2">
                  <input type="checkbox" checked={formats.has(f)} onChange={() => setFormats(toggle(formats, f))} />{formatLabels[f]}
                </label>
              ))}
            </div>
          </section>
          <section className="space-y-3 text-sm">
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={includeDocuments} onChange={(e) => setIncludeDocuments(e.target.checked)} />
              <span>Include document files<span className="block text-muted">Documents dated in the period, plus formation, operating agreement and tax documents.</span></span>
            </label>
            <label className="flex items-start gap-2">
              <input type="checkbox" className="mt-1" checked={includeEin} onChange={(e) => setIncludeEin(e.target.checked)} />
              <span>Include the EIN<span className="block text-muted">Off by default. Only tick this when sending to your CPA through a secure channel.</span></span>
            </label>
          </section>
          <div className="flex items-center justify-end gap-3 border-t border-line pt-5">
            {progress && <span className="text-sm text-muted">{progress}</span>}
            <Button disabled={!ready} onClick={() => void build()}>{progress ? 'Building…' : 'Build and download'}</Button>
          </div>
          {result && (
            <div className={`rounded-xl p-4 text-sm ${result.length ? 'bg-attention-soft' : 'bg-good-soft'}`}>
              {result.length === 0 ? 'Package downloaded.' : <>
                <p className="font-medium">Package downloaded, with notes for you to check:</p>
                <ul className="mt-1 list-disc pl-5">{result.map((w) => <li key={w}>{w}</li>)}</ul>
              </>}
            </div>
          )}
          <ErrorNote error={error} />
        </div>
      </Card>
      <div className="mt-6">
        <Card title="Recent exports">
          <Table head={['When', 'Businesses', 'Period', 'Included']} empty={(log.data ?? []).length === 0 ? 'No exports yet.' : undefined}>
            {(log.data ?? []).map((x) => (
              <tr key={x.id}>
                <Td className="whitespace-nowrap">{formatDate(x.created_at.slice(0, 10))}</Td>
                <Td>{x.entity_ids.map(ename).join(', ')}</Td>
                <Td className="whitespace-nowrap">{formatDate(x.period_from)} – {formatDate(x.period_to)}</Td>
                <Td className="space-x-1">{x.formats.map((f) => <Badge key={f}>{f.toUpperCase()}</Badge>)}
                  {x.included_documents && <Badge>Docs</Badge>}{x.included_ein && <Badge tone="attention">EIN</Badge>}</Td>
              </tr>
            ))}
          </Table>
        </Card>
      </div>
    </div>
  )
}
