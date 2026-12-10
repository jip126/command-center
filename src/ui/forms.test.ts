// The kit's Button defaults to type="button", so a form's submit button must say
// type="submit" or clicking it does nothing. This guards against that mistake.
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'

const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const p = join(dir, n)
  return statSync(p).isDirectory() ? files(p) : p.endsWith('.tsx') ? [p] : []
})

test('every Button inside a form either submits or has its own click handler', () => {
  const bad: string[] = []
  for (const f of files('src')) {
    const src = readFileSync(f, 'utf8')
    if (!src.includes('<form')) continue
    for (const m of src.matchAll(/<Button\b([^>]*?)>/gs)) {
      const attrs = m[1]
      if (!/\btype=/.test(attrs) && !/\bonClick=/.test(attrs)) bad.push(`${f}: <Button${attrs.slice(0, 60)}>`)
    }
  }
  expect(bad).toEqual([])
})
