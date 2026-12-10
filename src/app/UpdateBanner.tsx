import { useEffect, useState } from 'react'

// The main script name changes with every build. When the server's copy of
// index.html names a different one, a newer version has been deployed.
const scriptOf = (html: string) => html.match(/\/assets\/index-[\w-]+\.js/)?.[0] ?? null
const current = () => document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/index-"]')?.getAttribute('src') ?? null

export function UpdateBanner() {
  const [stale, setStale] = useState(false)
  useEffect(() => {
    const mine = current()
    if (!mine) return // dev server
    const check = async () => {
      try {
        const res = await fetch('/index.html', { cache: 'no-store' })
        const latest = scriptOf(await res.text())
        if (latest && latest !== mine) setStale(true)
      } catch { /* offline: try again later */ }
    }
    const onVisible = () => { if (document.visibilityState === 'visible') void check() }
    const timer = setInterval(() => void check(), 5 * 60_000)
    document.addEventListener('visibilitychange', onVisible)
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVisible) }
  }, [])
  if (!stale) return null
  return (
    <div role="status" className="fixed bottom-5 left-1/2 z-30 flex -translate-x-1/2 items-center gap-4 rounded-xl border border-line bg-card px-5 py-3 text-sm shadow-lg">
      <span>A newer version of the app is available.</span>
      <button className="rounded-lg bg-accent px-3 py-1.5 font-medium text-white hover:opacity-90" onClick={() => location.reload()}>Reload</button>
    </div>
  )
}
