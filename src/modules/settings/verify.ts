// Checks a downloaded backup file in the browser: decrypts it with the owner's
// private key, unzips it and reads the tar listing, without saving anything.
import { Decrypter, generateX25519Identity, identityToRecipient } from 'age-encryption'

export type BackupKey = { identity: string; recipient: string }

// X25519 keys, the kind every age tool (including the backup job's) can use.
export async function newBackupKey(): Promise<BackupKey> {
  const identity = await generateX25519Identity()
  return { identity, recipient: await identityToRecipient(identity) }
}

export const keyFileText = (k: BackupKey, createdAt = new Date()) =>
  `# Command Center backup key, created ${createdAt.toISOString()}\n` +
  `# Keep this file somewhere safe and offline. Without it the backups cannot be opened.\n` +
  `# public key: ${k.recipient}\n${k.identity}\n`

// Reads the AGE-SECRET-KEY line out of a key file (or pasted text).
export function parseIdentity(text: string): string | null {
  const line = text.split(/\r?\n/).map((l) => l.trim()).find((l) => /^AGE-SECRET-KEY-1[0-9A-Z]+$/.test(l))
  return line ?? null
}

export type TarEntry = { name: string; size: number }
export type Verified = { entries: TarEntry[]; totalBytes: number; rowCounts: Record<string, number> | null; storageFiles: number | null }

const WANTED = new Set(['row_counts.json', 'storage_manifest.json'])
const clean = (n: string) => n.replace(/^\.\//, '')

// Minimal streaming tar reader (ustar plus GNU long names), enough for listing.
export async function readTar(stream: ReadableStream<Uint8Array>) {
  const entries: TarEntry[] = []
  const small: Record<string, Uint8Array> = {}
  const reader = stream.getReader()
  let buf = new Uint8Array(0)
  let done = false
  const need = async (n: number) => {
    while (buf.length < n && !done) {
      const r = await reader.read()
      if (r.done) done = true
      else { const b = new Uint8Array(buf.length + r.value.length); b.set(buf); b.set(r.value, buf.length); buf = b }
    }
    return buf.length >= n
  }
  const take = (n: number) => { const out = buf.slice(0, n); buf = buf.slice(n); return out }
  const dec = new TextDecoder()
  const str = (b: Uint8Array) => dec.decode(b).replace(/\0.*$/s, '')
  let longName: string | null = null
  for (;;) {
    if (!(await need(512))) break
    const h = take(512)
    if (h.every((x) => x === 0)) break
    const size = parseInt(str(h.subarray(124, 136)).trim() || '0', 8)
    const type = String.fromCharCode(h[156] || 48)
    const prefix = str(h.subarray(345, 500))
    const name = longName ?? (prefix ? `${prefix}/${str(h.subarray(0, 100))}` : str(h.subarray(0, 100)))
    longName = null
    const padded = Math.ceil(size / 512) * 512
    // Skip the body in chunks so large files never sit in memory.
    let left = padded
    const keep = type === 'L' || (type !== '5' && WANTED.has(clean(name)) && size < 5_000_000)
    const kept: Uint8Array[] = []
    while (left > 0) {
      if (!(await need(1))) throw new Error('The backup file ends early. It may be damaged or incomplete.')
      const chunk = take(Math.min(left, buf.length, 1 << 20))
      if (keep) kept.push(chunk)
      left -= chunk.length
    }
    const body = () => { const all = new Uint8Array(padded); let o = 0; for (const c of kept) { all.set(c, o); o += c.length } return all.subarray(0, size) }
    if (type === 'L') { longName = str(body()); continue }
    if (type === '0' || type === '\0' || type === '7') {
      entries.push({ name: clean(name), size })
      if (keep) small[clean(name)] = body()
    }
  }
  reader.releaseLock()
  return { entries, small }
}

export async function verifyBackup(file: Blob, identityText: string): Promise<Verified> {
  const identity = parseIdentity(identityText)
  if (!identity) throw new Error('That does not look like a backup key file. It should contain a line starting with AGE-SECRET-KEY-1.')
  const d = new Decrypter()
  d.addIdentity(identity)
  let plain: ReadableStream<Uint8Array>
  try {
    plain = await d.decrypt(file.stream() as ReadableStream<Uint8Array>)
  } catch {
    throw new Error('This key does not open this backup. Check that you picked the right key file.')
  }
  const tar = plain.pipeThrough(new DecompressionStream('gzip') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>)
  const { entries, small } = await readTar(tar)
  const json = (n: string) => (small[n] ? JSON.parse(new TextDecoder().decode(small[n])) : null)
  const manifest = json('storage_manifest.json') as { files?: number } | null
  return {
    entries,
    totalBytes: entries.reduce((s, e) => s + e.size, 0),
    rowCounts: json('row_counts.json'),
    storageFiles: manifest?.files ?? null,
  }
}
