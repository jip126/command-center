import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { db, unwrap } from '../../lib/supabase'

export type BackupSettings = { age_recipient: string; updated_at: string }
export type BackupRun = {
  id: string; started_at: string; finished_at: string; status: 'ok' | 'failed'; file_name: string | null
  size_bytes: number | null; sha256: string | null; row_counts: Record<string, number> | null
  storage_files: number | null; restore_test: 'passed' | 'failed' | 'skipped' | null; message: string | null; run_url: string | null
}

export const useBackupSettings = () =>
  useQuery({
    queryKey: ['backup_settings'],
    queryFn: async () => (await unwrap<BackupSettings[]>(db().from('backup_settings').select('age_recipient, updated_at')))[0] ?? null,
  })

export const useBackupRuns = () =>
  useQuery({
    queryKey: ['backup_runs'],
    queryFn: () => unwrap<BackupRun[]>(db().from('backup_runs').select('*').order('finished_at', { ascending: false }).limit(30)),
  })

export function useSaveRecipient() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (age_recipient: string) => unwrap(db().from('backup_settings').upsert({ id: true, age_recipient })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['backup_settings'] }),
  })
}
