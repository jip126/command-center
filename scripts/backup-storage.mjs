// Downloads every file in the private "documents" bucket into a folder, for
// the encrypted backup. Runs only in GitHub Actions with the secret key.
import { createClient } from '@supabase/supabase-js'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const [out] = process.argv.slice(2)
const url = process.env.SUPABASE_URL
const key = process.env.SUPABASE_SERVICE_KEY
if (!out || !url || !key) throw new Error('usage: SUPABASE_URL=… SUPABASE_SERVICE_KEY=… node backup-storage.mjs <dir>')
const client = createClient(url, key, { auth: { persistSession: false } })
const bucket = 'documents'

async function list(prefix) {
  const files = []
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await client.storage.from(bucket).list(prefix, { limit: 1000, offset })
    if (error) throw error
    for (const e of data) {
      const path = prefix ? `${prefix}/${e.name}` : e.name
      if (e.id === null) files.push(...(await list(path))) // a folder
      else files.push({ path, size: e.metadata?.size ?? null })
    }
    if (data.length < 1000) return files
  }
}

const files = await list('')
let bytes = 0
for (const f of files) {
  const { data, error } = await client.storage.from(bucket).download(f.path)
  if (error) throw new Error(`Could not download ${f.path}: ${error.message}`)
  const buf = Buffer.from(await data.arrayBuffer())
  bytes += buf.length
  const target = join(out, f.path)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, buf)
}
writeFileSync(join(out, '..', 'storage_manifest.json'), JSON.stringify({ bucket, files: files.length, bytes, paths: files.map((f) => f.path) }, null, 2))
console.log(`${files.length} files, ${bytes} bytes`)
