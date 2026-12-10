import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Encrypter } from 'age-encryption'
import { describe, expect, it } from 'vitest'
import { keyFileText, newBackupKey, parseIdentity, verifyBackup } from './verify'

function makeTarGz() {
  const dir = mkdtempSync(join(tmpdir(), 'bk-'))
  const out = join(dir, 'out')
  mkdirSync(join(out, 'storage', 'entity-a', 'a-very-long-folder-name-'.repeat(5)), { recursive: true })
  writeFileSync(join(out, 'schema.sql'), 'create table x();\n')
  writeFileSync(join(out, 'data.sql'), 'x'.repeat(700_000))
  writeFileSync(join(out, 'row_counts.json'), JSON.stringify({ legal_entities: 2, journal_lines: 10 }))
  writeFileSync(join(out, 'storage_manifest.json'), JSON.stringify({ files: 1 }))
  writeFileSync(join(out, 'storage', 'entity-a', 'a-very-long-folder-name-'.repeat(5), 'receipt.pdf'), 'pdf')
  execFileSync('tar', ['-czf', join(dir, 'b.tar.gz'), '-C', out, '.'])
  return readFileSync(join(dir, 'b.tar.gz'))
}

describe('backup verification', () => {
  it('opens a backup made with the key and lists its contents', async () => {
    const key = await newBackupKey()
    expect(key.recipient).toMatch(/^age1[02-9ac-hj-np-z]{58}$/)
    const e = new Encrypter()
    e.addRecipient(key.recipient)
    const enc = await e.encrypt(new Uint8Array(makeTarGz()))
    const text = keyFileText(key)
    expect(parseIdentity(text)).toBe(key.identity)
    const v = await verifyBackup(new Blob([enc as Uint8Array<ArrayBuffer>]), text)
    expect(v.rowCounts).toEqual({ legal_entities: 2, journal_lines: 10 })
    expect(v.storageFiles).toBe(1)
    const names = v.entries.map((x) => x.name)
    expect(names).toContain('data.sql')
    expect(names.some((n) => n.endsWith('/receipt.pdf') && n.length > 100)).toBe(true)
    expect(v.entries.find((x) => x.name === 'data.sql')?.size).toBe(700_000)
  })

  it('says so when the key is wrong', async () => {
    const a = await newBackupKey()
    const b = await newBackupKey()
    const e = new Encrypter()
    e.addRecipient(a.recipient)
    const enc = await e.encrypt(new Uint8Array(makeTarGz()))
    await expect(verifyBackup(new Blob([enc as Uint8Array<ArrayBuffer>]), b.identity)).rejects.toThrow(/does not open/)
    await expect(verifyBackup(new Blob([enc as Uint8Array<ArrayBuffer>]), 'nonsense')).rejects.toThrow(/does not look like/)
  })
})
