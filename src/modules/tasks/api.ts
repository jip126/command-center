import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { db, unwrap } from '../../lib/supabase'

export type Task = {
  id: string; entity_id: string; template_code: string | null; title: string; description: string | null
  category: string; is_readiness: boolean; status: TaskStatus; priority: 'low' | 'normal' | 'high'
  blocked_reason: string | null; due_date: string | null; completed_at: string | null
  completed_automatically: boolean; sort_order: number
}
export type TaskStatus = 'not_started' | 'in_progress' | 'blocked' | 'done' | 'not_applicable'
export type Template = { code: string; only_when_formed: boolean }

export const statuses: readonly (readonly [TaskStatus, string])[] = [
  ['not_started', 'Not started'], ['in_progress', 'In progress'], ['blocked', 'Blocked'], ['done', 'Done'], ['not_applicable', 'Not needed'],
]
export const categoryLabels: Record<string, string> = {
  banking: 'Banking', legal: 'Legal', tax: 'Tax', compliance: 'Compliance', operations: 'Operations', credit: 'Business credit',
}

export const useTasks = (entityId?: string) =>
  useQuery({
    queryKey: ['tasks', entityId ?? 'all'],
    queryFn: () => {
      let q = db().from('tasks').select('*')
      if (entityId) q = q.eq('entity_id', entityId)
      return unwrap<Task[]>(q.order('sort_order').order('created_at'))
    },
  })

export const useTemplates = () =>
  useQuery({
    queryKey: ['readiness_templates'],
    staleTime: Infinity,
    queryFn: () => unwrap<Template[]>(db().from('readiness_templates').select('code, only_when_formed')),
  })

export function useUpdateTask() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: ({ id, ...v }: Partial<Task> & { id: string }) => unwrap(db().from('tasks').update(v).eq('id', id)),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['tasks'] }); void qc.invalidateQueries({ queryKey: ['notifications'] }) },
  })
}

export function useAddTask() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { entity_id: string; title: string; description?: string | null; due_date?: string | null; priority?: string; sort_order?: number }) =>
      unwrap(db().from('tasks').insert(v)),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tasks'] }),
  })
}

export function useDeleteTask() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (id: string) => unwrap(db().from('tasks').delete().eq('id', id)),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tasks'] }),
  })
}

/** Readiness progress: items marked "not needed" don't count. */
export function progress(tasks: Task[]) {
  const items = tasks.filter((t) => t.is_readiness && t.status !== 'not_applicable')
  const done = items.filter((t) => t.status === 'done').length
  return { done, total: items.length, blocked: tasks.filter((t) => t.status === 'blocked').length }
}
