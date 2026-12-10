// Fails the build if anything that looks like a server secret ends up in the
// browser bundle (acceptance scenario 15).
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const patterns = [
  [/service_role/i, 'Supabase service role reference'],
  [/eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]*cm9sZSI6InNlcnZpY2Vfcm9sZS[A-Za-z0-9_-]*/, 'Supabase service-role JWT'],
  [/sb_secret_[A-Za-z0-9_-]{10,}/, 'Supabase secret key'],
  [/access-(sandbox|production)-[0-9a-f-]{20,}/, 'Plaid access token'],
  [/PLAID_SECRET/, 'Plaid secret name'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'Private key'],
  // An actual key (the library itself contains the bare prefix).
  [/AGE-SECRET-KEY-1[02-9AC-HJ-NP-Z]{58}/, 'age private key'],
]

const files = []
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) walk(p)
    else if (/\.(js|css|html|map|json|txt)$/.test(name)) files.push(p)
  }
}
walk('dist')

let failed = false
for (const file of files) {
  const text = readFileSync(file, 'utf8')
  for (const [re, label] of patterns) {
    if (re.test(text)) {
      console.error(`Secret check failed: ${label} found in ${file}`)
      failed = true
    }
  }
}
if (failed) process.exit(1)
console.log(`Secret check passed (${files.length} files scanned)`)
