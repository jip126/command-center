# Restoring from a backup

Backups are files named `command-center_YYYY-MM-DD_HHMM.tar.gz.age` in the
private `command-center-backups` repository (one folder per year). Each is
encrypted to the backup key you created under Settings, Backup key. You need
that key file. Without it nobody can open the backups.

## 1. Check that a backup opens (no install needed)

In the app, open Settings, Check a backup, and pick the `.age` file and your key
file. It opens in the browser and lists the contents and record counts.

## 2. Decrypt and unpack

Install [age](https://github.com/FiloSottile/age) (Windows: `winget install FiloSottile.age`).

```
age -d -i command-center-backup-key-YYYY-MM-DD.txt -o backup.tar.gz command-center_2026-12-14_0917.tar.gz.age
tar -xzf backup.tar.gz -C restore
```

`restore/` then holds:

| File | What it is |
| --- | --- |
| `roles.sql`, `schema.sql`, `data.sql` | The database dump (Supabase CLI format) |
| `row_counts.json` | Record counts at backup time |
| `storage/` | Every document file, in the same paths as the `documents` bucket |
| `storage_manifest.json` | The list of document files |

## 3. Restore the database into a new Supabase project

1. Create a new Supabase project (Free). Copy its session pooler connection
   string (Project settings, Database, Connection string, Session pooler).
2. Load the dump in this order, in one transaction:

   ```
   psql "<connection string>" --single-transaction -v ON_ERROR_STOP=1 \
     -f restore/roles.sql -f restore/schema.sql \
     -c "SET session_replication_role = replica" -f restore/data.sql
   ```

   `session_replication_role = replica` stops triggers from firing again while
   the data loads, so posted journal entries and the audit log come back
   exactly as they were.
3. Compare counts: `psql "<connection string>" -At -c "select public.backup_row_counts()"`
   should match `row_counts.json`.

Restoring into the existing project instead is possible but overwrites what is
there; do it only into a new project, then switch over.

## 4. Restore document files

Upload the contents of `restore/storage/` into the new project's private
`documents` bucket keeping the same paths (for example with the Supabase CLI:
`npx supabase@3.6.0 storage cp -r restore/storage ss:///documents --remote=<new project ref>`).

## 5. Point the app at the new project

Update `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in `netlify.toml`, the
`SUPABASE_URL` in `.github/workflows/backup.yml`, and the `SUPABASE_DB_URL` and
`SUPABASE_SERVICE_KEY` repository secrets (`BACKUP_TOKEN` stays as it is), then redeploy. Users sign in again
and re-enroll MFA if the auth schema was not carried over.

## The automatic restore test

Every backup run already does steps 2 to 3 against a throwaway local Supabase
database inside GitHub Actions and records "Restore test: passed" in Settings.
