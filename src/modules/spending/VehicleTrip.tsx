import { useState, type FormEvent } from 'react'
import { formatDate, today } from '../../lib/dates'
import { formatMoney, parseMoney } from '../../lib/money'
import { Button, Card, ErrorNote, Field, Input, Select, Table, Td } from '../../ui/kit'
import { useEntities } from '../entities/api'
import { mileageAmount, parseMiles, rateLabel, useMileageRates, useRecordTrip, useTrips } from './api'

/** Log a business trip in a personal vehicle. Shown inside Quick Expense. */
export function TripForm({ defaultEntity, onDone, onCancel }: { defaultEntity?: string; onDone: () => void; onCancel: () => void }) {
  const entities = useEntities()
  const rates = useMileageRates()
  const record = useRecordTrip()
  const [f, setF] = useState({ entity: defaultEntity ?? '', date: today(), miles: '', useOdometer: false, start: '', end: '', roundTrip: false,
    origin: '', destination: '', purpose: '', gas: '', treatment: 'due_to_owner' })
  const [problem, setProblem] = useState('')
  const rate = rates.data?.find((r) => r.year === Number(f.date.slice(0, 4)))
  const oneWay = f.useOdometer
    ? (() => { const a = parseMiles(f.start), b = parseMiles(f.end); return a !== null && b !== null && b > a ? b - a : null })()
    : parseMiles(f.miles)
  const miles = oneWay === null ? null : oneWay * (f.roundTrip && !f.useOdometer ? 2 : 1)
  const amount = miles !== null && rate ? mileageAmount(miles, rate.rate_tenth_cents) : null

  async function submit(e: FormEvent) {
    e.preventDefault()
    setProblem('')
    if (miles === null) return setProblem(f.useOdometer ? 'The ending odometer must be higher than the start.' : 'Enter the miles, like 42.3')
    if (!rate) return setProblem(`No mileage rate is set for ${f.date.slice(0, 4)}. Add it under Settings.`)
    let gas: bigint | null = null
    if (f.gas.trim()) { try { gas = parseMoney(f.gas) } catch { return setProblem('Enter the gas amount like 18.50, or leave it blank.') } }
    await record.mutateAsync({ entity: f.entity, date: f.date, milesTenths: miles, purpose: f.purpose.trim(), origin: f.origin.trim(),
      destination: f.destination.trim(), roundTrip: f.roundTrip, gasMinor: gas, ownerTreatment: f.treatment,
      odometerStart: f.useOdometer ? Math.floor(parseMiles(f.start)! / 10) : null, odometerEnd: f.useOdometer ? Math.floor(parseMiles(f.end)! / 10) : null })
    onDone()
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="grid grid-cols-2 gap-4">
        <Field label="Whose trip is this?">
          <Select required value={f.entity} onChange={(e) => setF({ ...f, entity: e.target.value })}
            options={[['', 'Choose a business…'], ...(entities.data ?? []).map((x) => [x.id, x.legal_name] as const)]} />
        </Field>
        <Field label="Date"><Input type="date" required value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} /></Field>
        <Field label="From"><Input value={f.origin} placeholder="Home" onChange={(e) => setF({ ...f, origin: e.target.value })} /></Field>
        <Field label="To"><Input value={f.destination} placeholder="Client office" onChange={(e) => setF({ ...f, destination: e.target.value })} /></Field>
      </div>
      <Field label="Business purpose" hint="Keep it specific. Date, miles, destination and purpose make up the trip record your CPA will want.">
        <Input required value={f.purpose} placeholder="Meeting with the art contractor" onChange={(e) => setF({ ...f, purpose: e.target.value })} />
      </Field>
      <div className="flex gap-4 text-sm">
        <label className="flex items-center gap-2"><input type="radio" checked={!f.useOdometer} onChange={() => setF({ ...f, useOdometer: false })} /> Miles</label>
        <label className="flex items-center gap-2"><input type="radio" checked={f.useOdometer} onChange={() => setF({ ...f, useOdometer: true })} /> Odometer readings</label>
      </div>
      {f.useOdometer ? (
        <div className="grid grid-cols-2 gap-4">
          <Field label="Odometer at start"><Input required inputMode="numeric" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></Field>
          <Field label="Odometer at end"><Input required inputMode="numeric" value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></Field>
        </div>
      ) : (
        <div className="grid grid-cols-2 items-end gap-4">
          <Field label="Miles (one way)"><Input required autoFocus inputMode="decimal" placeholder="0.0" value={f.miles} onChange={(e) => setF({ ...f, miles: e.target.value })} /></Field>
          <label className="mb-2 flex items-center gap-2 text-sm"><input type="checkbox" checked={f.roundTrip} onChange={(e) => setF({ ...f, roundTrip: e.target.checked })} /> Round trip (doubles the miles)</label>
        </div>
      )}
      <div className="rounded-lg bg-accent-soft px-3 py-2 text-sm text-accent">
        {rate
          ? <>{miles !== null ? `${(miles / 10).toFixed(1)} miles × ${rateLabel(rate.rate_tenth_cents)} = ` : `Rate for ${rate.year}: ${rateLabel(rate.rate_tenth_cents)} a mile. `}<strong>{amount !== null && formatMoney(amount)}</strong></>
          : `No mileage rate is set for ${f.date.slice(0, 4)}. Add it under Settings.`}
      </div>
      <Field label="Gas paid (optional)" hint="Kept with the trip for your records only. The mileage rate already covers gas, so it is not expensed again.">
        <Input inputMode="decimal" placeholder="0.00" value={f.gas} onChange={(e) => setF({ ...f, gas: e.target.value })} />
      </Field>
      <Field label="How should the business record it?" hint="Your CPA can advise which fits. The app records your choice and does not decide tax treatment.">
        <Select value={f.treatment} onChange={(e) => setF({ ...f, treatment: e.target.value })}
          options={[['due_to_owner', 'Owed back to me (reimbursement)'], ['contribution', 'Owner contribution (money put into the business)']]} />
      </Field>
      {problem && <p className="text-sm text-problem">{problem}</p>}
      <ErrorNote error={record.error} />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="secondary" onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={record.isPending}>{record.isPending ? 'Saving…' : 'Save trip'}</Button>
      </div>
    </form>
  )
}

/** A business's mileage log (shown on its Cash Flow tab when it has trips). */
export function MileageLog({ entityId }: { entityId: string }) {
  const trips = useTrips(entityId)
  const list = (trips.data ?? []).filter((t) => t.expense_status === 'posted')
  if (list.length === 0) return null
  return (
    <Card title="Mileage log">
      <Table head={['Date', 'Trip', 'Purpose', 'Miles', 'Rate', 'Expensed', 'Gas (record only)']}>
        {list.map((t) => (
          <tr key={t.id}>
            <Td className="whitespace-nowrap">{formatDate(t.trip_date)}</Td>
            <Td>{[t.origin, t.destination].filter(Boolean).join(' → ') || '—'}{t.round_trip && <span className="text-muted"> (round trip)</span>}</Td>
            <Td>{t.purpose}</Td>
            <Td className="tabular">{(t.miles_tenths / 10).toFixed(1)}</Td>
            <Td className="tabular">{rateLabel(t.rate_tenth_cents)}</Td>
            <Td className="tabular">{formatMoney(BigInt(t.amount_minor))}</Td>
            <Td className="tabular text-muted">{t.gas_minor !== null ? formatMoney(BigInt(t.gas_minor)) : ''}</Td>
          </tr>
        ))}
      </Table>
    </Card>
  )
}
