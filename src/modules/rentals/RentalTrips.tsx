// Trips to the rental property to care for the house: same format as business trips,
// expensed as Schedule E travel (line 6).
import { useState } from 'react'
import { Button, Dialog, PageHeader } from '../../ui/kit'
import { TripBuilder, TripLogView, type TripStore } from '../spending/Trips'
import { attachRentalReceipt, openReceipt, useRentalTrips, useSaveRentalTrip, useVoidEntries, useVoidRentalTrip, type RentalProperty } from './api'

export function RentalTrips({ p }: { p: RentalProperty }) {
  const trips = useRentalTrips(p.id)
  const save = useSaveRentalTrip(p.id)
  const voidTrip = useVoidRentalTrip()
  const removeCost = useVoidEntries()
  const [adding, setAdding] = useState(false)
  const store: TripStore = {
    owner: `${p.name} (rental property)`,
    save: (v) => save.mutateAsync(v),
    saveReceipt: (id, file) => attachRentalReceipt(p.id, id, file),
    removeCost: (id) => removeCost.mutate([id]),
    removing: removeCost.isPending,
    removeError: removeCost.error,
  }
  const list = trips.data ?? []
  return (
    <div>
      <PageHeader title="Trips" subtitle="Trips to the house to look after it: mileage, lodging, meals and other travel costs, counted as rental travel on Schedule E."
        actions={<Button onClick={() => setAdding(true)}>Log a trip</Button>} />
      {trips.isLoading ? <p className="text-muted">Loading…</p> : list.length === 0 ? (
        <p className="rounded-2xl border border-line bg-card p-6 text-sm text-muted">No trips logged yet.</p>
      ) : (
        <TripLogView list={list} title="Trips to the property" error={voidTrip.error ?? removeCost.error}
          voiding={voidTrip.isPending} removing={removeCost.isPending}
          onVoid={(t) => voidTrip.mutate(t.id)} onRemove={(id) => removeCost.mutate([id])}
          openReceipt={(path) => openReceipt(path, path.split('/').pop() ?? 'receipt')}
          editor={(t, close) => <TripBuilder trip={t} store={store} onDone={close} onCancel={close} />} />
      )}
      <p className="mt-4 text-xs text-muted">Each cost is logged under Income and expenses as travel. Meals on these trips are listed in full; your CPA applies the 50% meal limit.</p>
      {adding && (
        <Dialog open wide title="Log a trip to the property" onClose={() => setAdding(false)}>
          <TripBuilder store={store} onDone={() => setAdding(false)} onCancel={() => setAdding(false)} />
        </Dialog>
      )}
    </div>
  )
}
