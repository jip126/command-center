import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { db, unwrap } from '../../lib/supabase'
import { MAX_BYTES } from '../documents/api'
import type { TravelMode, Trip, TripCost, TripCostInput, TripCostKind, TripInfo, TripLeg, TripPlace } from '../spending/api'

export type RentalProperty = {
  id: string; name: string
  address_line1: string | null; address_line2: string | null; city: string | null; region: string; postal_code: string | null
  ownership: 'personal' | 'llc'; owner_entity_id: string | null
  property_type: string; status: 'rented' | 'vacant' | 'sold'
  purchase_date: string | null; placed_in_service_date: string | null
  purchase_price_minor: number | null; closing_costs_minor: number | null; land_value_minor: number | null
  monthly_rent_minor: number | null; rent_due_day: number | null; lease_start: string | null; lease_end: string | null
  security_deposit_minor: number | null; managed_by: string | null; hoa_name: string | null; hoa_dues_minor: number | null
  debt_status: 'unknown' | 'none' | 'has_debt'
  mortgage_lender: string | null; mortgage_account_mask: string | null; mortgage_balance_minor: number | null
  mortgage_balance_as_of: string | null; mortgage_rate_bps: number | null; mortgage_payment_minor: number | null
  mortgage_due_day: number | null; mortgage_escrow: boolean
  notes: string | null
}

export type RentalBill = { id: string; property_id: string; name: string; vendor: string | null; category: string
  usual_amount_minor: number | null; frequency: 'monthly' | 'quarterly' | 'annual' | 'as_needed'; active: boolean }

export type RentalEntry = { id: string; property_id: string; entry_date: string; category: string; amount_minor: number
  payee: string | null; memo: string | null; bill_id: string | null; period_month: string | null; group_id: string | null
  trip_id?: string | null
  receipt_path: string | null; receipt_name: string | null; voided_at: string | null }

export const useRentalProperties = () =>
  useQuery({
    queryKey: ['rental_properties'],
    queryFn: async () => (await unwrap<RentalProperty[]>(db().from('rental_properties').select('*')))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })),
  })

export const useRentalBills = (propertyId: string) =>
  useQuery({
    queryKey: ['rental_bills', propertyId],
    queryFn: () => unwrap<RentalBill[]>(db().from('rental_bills').select('*').eq('property_id', propertyId).order('name')),
  })

export const fetchRentalEntries = (propertyId: string, from?: string, to?: string) => {
  let q = db().from('rental_entries').select('*').eq('property_id', propertyId).is('voided_at', null)
  if (from) q = q.gte('entry_date', from)
  if (to) q = q.lte('entry_date', to)
  return unwrap<RentalEntry[]>(q.order('entry_date', { ascending: false }).order('created_at', { ascending: false }).limit(20000))
}

export const useRentalEntries = (propertyId: string) =>
  useQuery({ queryKey: ['rental_entries', propertyId], queryFn: () => fetchRentalEntries(propertyId) })

const invalidate = (qc: ReturnType<typeof useQueryClient>) => {
  void qc.invalidateQueries({ queryKey: ['rental_properties'] })
  void qc.invalidateQueries({ queryKey: ['rental_bills'] })
  void qc.invalidateQueries({ queryKey: ['rental_entries'] })
}

export function useSaveProperty() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: Partial<RentalProperty>) =>
      v.id
        ? unwrap<RentalProperty>(db().from('rental_properties').update(v).eq('id', v.id).select().single())
        : unwrap<RentalProperty>(db().from('rental_properties').insert(v).select().single()),
    onSuccess: () => invalidate(qc),
  })
}

export function useSaveBill() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: Partial<RentalBill>) =>
      v.id ? unwrap(db().from('rental_bills').update(v).eq('id', v.id)) : unwrap(db().from('rental_bills').insert(v)),
    onSuccess: () => invalidate(qc),
  })
}

async function uploadReceipt(propertyId: string, file: File) {
  if (file.size > MAX_BYTES) throw new Error('Files can be at most 50 MB.')
  const safe = file.name.replace(/[/\\]/g, '_')
  const path = `${propertyId}/${crypto.randomUUID()}/${safe}`
  const { error } = await db().storage.from('rental-files').upload(path, file, { contentType: file.type || undefined, upsert: false })
  if (error) throw new Error(error.message)
  return { receipt_path: path, receipt_name: file.name }
}

export type EntryInput = Omit<Partial<RentalEntry>, 'amount_minor'> & { amount_minor: bigint | number }

/** Saves one or more entries (a mortgage payment is several), with an optional receipt for all of them. */
export function useSaveEntries() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({ rows, file }: { rows: EntryInput[]; file?: File | null }) => {
      const receipt = file ? await uploadReceipt(rows[0].property_id!, file) : {}
      for (const r of rows) {
        const row = { ...r, ...receipt, amount_minor: r.amount_minor.toString() }
        if (r.id) await unwrap(db().from('rental_entries').update(row).eq('id', r.id))
        else await unwrap(db().from('rental_entries').insert(row))
      }
    },
    onSuccess: () => invalidate(qc),
  })
}

export function useVoidEntries() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (ids: string[]) =>
      unwrap(db().from('rental_entries').update({ voided_at: new Date().toISOString() }).in('id', ids)),
    onSuccess: () => invalidate(qc),
  })
}

export async function openReceipt(path: string, name: string) {
  const { data, error } = await db().storage.from('rental-files').createSignedUrl(path, 60, { download: name })
  if (error || !data) throw new Error(error?.message ?? 'Could not open the file.')
  window.open(data.signedUrl, '_blank', 'noopener')
}

export async function downloadReceipt(path: string) {
  const { data, error } = await db().storage.from('rental-files').download(path)
  if (error || !data) return null
  return new Uint8Array(await data.arrayBuffer())
}

// ---------------------------------------------------------------------------
// Trips to the property, in the same shape as business trips so the same
// trip builder and trip list show them.
// ---------------------------------------------------------------------------
type RentalTripRow = { id: string; property_id: string; name: string | null; purpose: string; start_date: string; end_date: string
  travel_mode: TravelMode; locations: TripPlace[]; met_with: string | null; discussed: string | null }

export const useRentalTrips = (propertyId: string) =>
  useQuery({
    queryKey: ['rental_entries', 'trips', propertyId],
    queryFn: async (): Promise<Trip[]> => {
      const [trips, entries] = await Promise.all([
        unwrap<RentalTripRow[]>(db().from('rental_trips').select('*').eq('property_id', propertyId).is('voided_at', null)
          .order('start_date', { ascending: false })),
        unwrap<(RentalEntry & { trip_id: string; trip_kind: string; details: Record<string, unknown> | null })[]>(db().from('rental_entries')
          .select('*').eq('property_id', propertyId).not('trip_id', 'is', null).is('voided_at', null).order('entry_date')),
      ])
      return trips.map((t) => {
        const mine = entries.filter((e) => e.trip_id === t.id)
        const days = mine.filter((e) => e.trip_kind === 'drive').map((e) => ({
          date: e.entry_date, legs: (e.details?.legs ?? []) as TripLeg[], miles_tenths: Number(e.details?.miles_tenths ?? 0),
          rate_tenth_cents: Number(e.details?.rate_tenth_cents ?? 0), amount_minor: Number(e.amount_minor), expense_detail_id: e.id,
        }))
        const items: TripCost[] = mine.filter((e) => e.trip_kind !== 'drive').map((e) => ({
          kind: e.trip_kind as TripCostKind, date: e.entry_date, amount_minor: Number(e.amount_minor), vendor: e.payee,
          description: String(e.details?.description ?? e.memo ?? ''), details: (e.details ?? {}) as TripCost['details'],
          expense_detail_id: e.id, receipt_document_id: e.receipt_path, paid_from: (e.details?.paid_with as string) || null,
        }))
        return { ...t, entity_id: '', status: 'posted' as const, days, items,
          miles_tenths: days.reduce((n, d) => n + d.miles_tenths, 0),
          amount_minor: mine.reduce((n, e) => n + Number(e.amount_minor), 0) }
      })
    },
  })

export function useSaveRentalTrip(propertyId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { trip: string | null; info: TripInfo; days: { date: string; legs: TripLeg[] }[]; items: (TripCostInput & { paid_with: string })[] }) =>
      unwrap<{ trip: string; days: string[]; items: string[] }>(db().rpc('save_rental_trip', {
        p_trip: v.trip, p_property: propertyId, p_info: v.info, p_days: v.days,
        p_items: v.items.map(({ account: _a, ...rest }) => rest),
      })),
    onSuccess: () => invalidate(qc),
  })
}

/** Stores a receipt for one trip cost. */
export async function attachRentalReceipt(propertyId: string, entryId: string, file: File) {
  const r = await uploadReceipt(propertyId, file)
  await unwrap(db().from('rental_entries').update(r).eq('id', entryId))
}

export function useVoidRentalTrip() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (tripId: string) => {
      const at = new Date().toISOString()
      await unwrap(db().from('rental_entries').update({ voided_at: at }).eq('trip_id', tripId).is('voided_at', null))
      await unwrap(db().from('rental_trips').update({ voided_at: at }).eq('id', tripId))
    },
    onSuccess: () => invalidate(qc),
  })
}
