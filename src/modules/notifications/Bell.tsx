import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { db, unwrap } from '../../lib/supabase'

type Notification = { id: string; title: string; link: string | null; kind: string; read_at: string | null; created_at: string }

export function NotificationBell() {
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const list = useQuery({
    queryKey: ['notifications'],
    refetchInterval: 15 * 60_000,
    queryFn: async () => {
      // Generates any new reminders (renewals, due dates, expiring documents) and then reads them.
      await unwrap(db().rpc('refresh_notifications'))
      return unwrap<Notification[]>(db().from('notifications').select('id, title, link, kind, read_at, created_at')
        .order('created_at', { ascending: false }).limit(30))
    },
  })
  const markRead = useMutation({
    mutationFn: (ids: string[]) => unwrap(db().from('notifications').update({ read_at: new Date().toISOString() }).in('id', ids)),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['notifications'] }),
  })
  const items = list.data ?? []
  const unread = items.filter((n) => !n.read_at)

  useEffect(() => {
    if (!open) return
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])

  return (
    <div className="relative" ref={ref}>
      <button aria-label={`Notifications${unread.length ? `, ${unread.length} unread` : ''}`} onClick={() => setOpen(!open)}
        className="relative rounded-lg p-2 text-muted hover:bg-stone-100 hover:text-ink">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </svg>
        {unread.length > 0 && (
          <span className="absolute -right-0.5 -top-0.5 min-w-5 rounded-full bg-accent px-1.5 text-center text-[0.7rem] font-semibold leading-5 text-white">
            {unread.length}
          </span>
        )}
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-2 w-80 rounded-2xl border border-line bg-card shadow-lg">
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <span className="font-medium">Notifications</span>
            {unread.length > 0 && (
              <button className="text-sm text-accent" onClick={() => markRead.mutate(unread.map((n) => n.id))}>Mark all read</button>
            )}
          </div>
          <ul className="max-h-96 divide-y divide-line overflow-y-auto">
            {items.length === 0 && <li className="px-4 py-6 text-center text-sm text-muted">You're all caught up.</li>}
            {items.map((n) => (
              <li key={n.id}>
                <Link to={n.link ?? '/'} className={`block px-4 py-3 text-sm hover:bg-page ${n.read_at ? 'text-muted' : ''}`}
                  onClick={() => { if (!n.read_at) markRead.mutate([n.id]); setOpen(false) }}>
                  {!n.read_at && <span className="mr-2 inline-block h-2 w-2 rounded-full bg-accent" />}
                  {n.title}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
