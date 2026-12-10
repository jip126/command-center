import { useMemo, useState } from 'react'
import { formatMoney } from '../../lib/money'
import { Button, Dialog, ErrorNote, Field, Select, Table, Td } from '../../ui/kit'
import { useImport, type FinancialAccount } from './api'
import { guessMapping, readCsv, sha256, toImportRows, type CsvMapping, type DateFormat } from './csv'

const MAX_BYTES = 5 * 1024 * 1024

export function ImportDialog({ account, onClose }: { account: FinancialAccount; onClose: () => void }) {
  const imp = useImport()
  const [file, setFile] = useState<{ name: string; text: string } | null>(null)
  const [mapping, setMapping] = useState<CsvMapping | null>(null)
  const [error, setError] = useState('')
  const parsed = useMemo(() => (file ? readCsv(file.text) : null), [file])
  const result = useMemo(() => (parsed && mapping ? toImportRows(parsed.records, mapping) : null), [parsed, mapping])

  async function choose(f: File | undefined) {
    setError('')
    if (!f) return
    if (f.size > MAX_BYTES) return setError('That file is over 5 MB. Split it by date range and import each part.')
    const text = await f.text()
    const p = readCsv(text)
    if (p.headers.length < 2) return setError('This does not look like a CSV file with a header row.')
    setFile({ name: f.name, text })
    const saved = account.csv_mapping
    setMapping(saved && p.headers.includes(saved.date) ? saved : guessMapping(p.headers))
  }

  async function run() {
    if (!file || !mapping || !result) return
    await imp.mutateAsync({ accountId: account.id, rows: result.rows, fileName: file.name, sha: await sha256(file.text), mapping })
  }

  const cols: readonly (readonly [string, string])[] = [['', '—'], ...(parsed?.headers ?? []).map((h) => [h, h] as const)]
  const set = (k: keyof CsvMapping) => (e: { target: { value: string } }) =>
    setMapping({ ...mapping!, [k]: e.target.value || undefined } as CsvMapping)

  return (
    <Dialog open title={`Import CSV into ${account.nickname}`} onClose={onClose}>
      {imp.data ? (
        <div className="space-y-4">
          <p className="text-[0.95rem]">
            Imported <strong>{imp.data.imported}</strong> of {imp.data.rows} rows.
            {imp.data.duplicates > 0 && <> {imp.data.duplicates} were already here and were skipped.</>}
          </p>
          <p className="text-sm text-muted">New transactions are waiting in Expenses › Needs review.</p>
          <div className="flex justify-end"><Button onClick={onClose}>Done</Button></div>
        </div>
      ) : (
        <div className="space-y-4">
          <input type="file" accept=".csv,text/csv" onChange={(e) => void choose(e.target.files?.[0])}
            className="block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-accent-soft file:px-3 file:py-2 file:text-accent" />
          {error && <p className="text-sm text-problem">{error}</p>}
          {mapping && parsed && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Date column"><Select options={cols} value={mapping.date} onChange={set('date')} /></Field>
                <Field label="Date format">
                  <Select options={[['MM/DD/YYYY', 'MM/DD/YYYY'], ['DD/MM/YYYY', 'DD/MM/YYYY'], ['YYYY-MM-DD', 'YYYY-MM-DD']]}
                    value={mapping.dateFormat} onChange={(e) => setMapping({ ...mapping, dateFormat: e.target.value as DateFormat })} />
                </Field>
                <Field label="Description column"><Select options={cols} value={mapping.description} onChange={set('description')} /></Field>
                <Field label="Amount column" hint="Or use separate columns below">
                  <Select options={cols} value={mapping.amount ?? ''} onChange={set('amount')} />
                </Field>
                <Field label="Money out column"><Select options={cols} value={mapping.debit ?? ''} onChange={set('debit')} /></Field>
                <Field label="Money in column"><Select options={cols} value={mapping.credit ?? ''} onChange={set('credit')} /></Field>
              </div>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={mapping.invertSign} onChange={(e) => setMapping({ ...mapping, invertSign: e.target.checked })} />
                Purchases show as positive numbers in this file (common for credit cards)
              </label>
              {result && (
                <>
                  <p className="text-sm text-muted">Preview: first {Math.min(5, result.rows.length)} of {result.rows.length} rows. Money out is negative.</p>
                  <Table head={['Date', 'Description', 'Amount']}>
                    {result.rows.slice(0, 5).map((r, i) => (
                      <tr key={i}><Td>{r.date}</Td><Td>{r.description}</Td><Td className="tabular text-right">{formatMoney(BigInt(r.amount_minor))}</Td></tr>
                    ))}
                  </Table>
                  {result.errors.length > 0 && (
                    <p className="text-sm text-attention">
                      {result.errors.length} rows could not be read and will be skipped (first: line {result.errors[0].line}, {result.errors[0].message}).
                    </p>
                  )}
                </>
              )}
              <p className="text-xs text-muted">Rows already imported are detected and skipped, so importing overlapping date ranges is safe.</p>
            </>
          )}
          <ErrorNote error={imp.error} />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onClose}>Cancel</Button>
            <Button onClick={() => void run()} disabled={!result || result.rows.length === 0 || imp.isPending}>
              {imp.isPending ? 'Importing…' : `Import ${result?.rows.length ?? ''} rows`}
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  )
}
