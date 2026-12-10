import { Fragment, useState, type FormEvent } from 'react'
import { formatDate, today } from '../../lib/dates'
import { formatMoney } from '../../lib/money'
import { Button, Card, ErrorNote, Field, Input, Select, Table, Td, TextArea } from '../../ui/kit'
import { useEntities } from '../entities/api'
import { mileageAmount, parseMiles, rateLabel, useMileageRates, useRecordTrip, useTrips } from './api'

type LegDraft = { from: string; to: string; miles: string }
const miles = (t: number) => (t / 10).toFixed(1)

/** Log a business trip in a personal vehicle, leg by leg. Shown inside Quick Expense. */
export function TripForm({ defaultEntity, onDone, onCancel }: { defaultEntity?: string; onDone: () => void; onCancel: () => void }) {
  const entities = useEntities()
  const rates = useMileageRates()
  const record = useRecordTrip()
  const [f, setF] = useState({ entity: defaultEntity ?? '', date: today(), purpose: '', metWith: '', discussed: '', treatment: 'due_to_owner' })
  const [legs, setLegs] = useState<LegDraft[]>([{ from: '', to: '', miles: '' }])
  const [problem, setProblem] = useState('')
  const rate = rates.data?.find((r) => r.year === Number(f.date.slice(0, 4)))
  const parsed = legs.map((l) => parseMiles(l.miles))
  const total = parsed.every((x) => x !== null) ? parsed.reduce<number>((t, x) => t + (x ?? 0), 0) : null
  const amount = total !== null && rate ? mileageAmount(total, rate.rate_tenth_cents) : null
  const setLeg = (i: number, patch: Partial<LegDraft>) => setLegs(legs.map((l, j) => (j === i ? { ...l, ...patch } : l)))
  const addLeg = (back = false) => {
    const last = legs[legs.length - 1]
    setLegs([...legs, back ? { from: last.to, to: legs[0].from, miles: '' } : { from: last.to, to: '', miles: '' }])
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    setProblem('')
    if (legs.some((l, i) => !l.from.trim() || !l.to.trim() || parsed[i] === null)) return setProblem('Each leg needs a start, an end and its miles (like 12.4).')
    if (!rate) return setProblem(`No mileage rate is set for ${f.date.slice(0, 4)}. Add it under Settings.`)
    await record.mutateAsync({ entity: f.entity, date: f.date, purpose: f.purpose.trim(), metWith: f.metWith.trim(), discussed: f.discussed.trim(),
      ownerTreatment: f.treatment, legs: legs.map((l, i) => ({ from: l.from.trim(), to: l.to.trim(), miles_tenths: parsed[i]! })) })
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
      </div>
      <Field label="Purpose of the trip"><Input required value={f.purpose} placeholder="Art review with the contractor" onChange={(e) => setF({ ...f, purpose: e.target.value })} /></Field>
      <Field label="Who you met with"><Input value={f.metWith} placeholder="Names and companies" onChange={(e) => setF({ ...f, metWith: e.target.value })} /></Field>
      <Field label="What was discussed"><TextArea value={f.discussed} onChange={(e) => setF({ ...f, discussed: e.target.value })} /></Field>

      <div>
        <p className="mb-1 text-sm font-medium">Travel legs</p>
        <div className="space-y-2">
          {legs.map((l, i) => (
            <div key={i} className="grid grid-cols-[1fr_1fr_6rem_1.5rem] items-center gap-2">
              <Input aria-label={`Leg ${i + 1} from`} placeholder="From" value={l.from} onChange={(e) => setLeg(i, { from: e.target.value })} />
              <Input aria-label={`Leg ${i + 1} to`} placeholder="To" value={l.to} onChange={(e) => setLeg(i, { to: e.target.value })} />
              <Input aria-label={`Leg ${i + 1} miles`} placeholder="Miles" inputMode="decimal" value={l.miles} onChange={(e) => setLeg(i, { miles: e.target.value })} />
              {legs.length > 1
                ? <button type="button" aria-label={`Remove leg ${i + 1}`} className="text-muted hover:text-problem" onClick={() => setLegs(legs.filter((_, j) => j !== i))}>✕</button>
                : <span />}
            </div>
          ))}
        </div>
        <div className="mt-2 flex gap-4 text-sm">
          <button type="button" className="text-accent" onClick={() => addLeg()}>+ Add a leg</button>
          {legs[0].from.trim() && <button type="button" className="text-accent" onClick={() => addLeg(true)}>+ Add the trip back to {legs[0].from.trim()}</button>}
        </div>
      </div>

      <div className="rounded-lg bg-accent-soft px-3 py-2 text-sm text-accent">
        {rate
          ? <>{total !== null ? `${miles(total)} miles × ${rateLabel(rate.rate_tenth_cents)} = ` : `Rate for ${rate.year}: ${rateLabel(rate.rate_tenth_cents)} a mile.`}<strong>{amount !== null && formatMoney(amount)}</strong></>
          : `No mileage rate is set for ${f.date.slice(0, 4)}. Add it under Settings.`}
      </div>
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
  const [open, setOpen] = useState<string | null>(null)
  const list = (trips.data ?? []).filter((t) => t.expense_status === 'posted')
  if (list.length === 0) return null
  return (
    <Card title="Mileage log">
      <Table head={['Date', 'Purpose', 'Met with', 'Miles', 'Rate', 'Expensed']}>
        {list.map((t) => (
          <Fragment key={t.id}>
            <tr className="cursor-pointer hover:bg-stone-50" onClick={() => setOpen(open === t.id ? null : t.id)}>
              <Td className="whitespace-nowrap">{formatDate(t.trip_date)}</Td>
              <Td className="font-medium">{t.purpose}</Td>
              <Td>{t.met_with ?? ''}</Td>
              <Td className="tabular">{miles(t.miles_tenths)}</Td>
              <Td className="tabular">{rateLabel(t.rate_tenth_cents)}</Td>
              <Td className="tabular">{formatMoney(BigInt(t.amount_minor))}</Td>
            </tr>
            {open === t.id && (
              <tr className="bg-stone-50">
                <Td className="text-xs text-muted">Legs</Td>
                <Td className="text-sm" >
                  <ul className="space-y-0.5">
                    {(t.legs ?? []).map((l, i) => <li key={i}>{l.from} → {l.to} <span className="tabular text-muted">{miles(l.miles_tenths)} mi</span></li>)}
                  </ul>
                  {t.discussed && <p className="mt-2 whitespace-pre-wrap text-muted">Discussed: {t.discussed}</p>}
                </Td>
                <Td /><Td /><Td /><Td />
              </tr>
            )}
          </Fragment>
        ))}
      </Table>
    </Card>
  )
}
