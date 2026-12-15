import type { LegalEntity } from '../entities/types'
import { useTasks, useTemplates, type Task } from './api'

export const order = (a: Task, b: Task) =>
  Number(b.status === 'blocked') - Number(a.status === 'blocked') ||
  Number(b.status === 'in_progress') - Number(a.status === 'in_progress') || a.sort_order - b.sort_order

/** The single next step for each business: its first open setup step, else its first open task. */
export function useNextSteps(entities: LegalEntity[]) {
  const tasks = useTasks()
  const templates = useTemplates()
  const later = new Set((templates.data ?? []).filter((t) => t.only_when_formed).map((t) => t.code))
  const next = new Map<string, Task>()
  for (const e of entities) {
    const formed = e.formation_status === 'formed'
    const mine = (tasks.data ?? []).filter((t) => t.entity_id === e.id && t.status !== 'done' && t.status !== 'not_applicable')
    const ready = mine.filter((t) => t.is_readiness && (formed || !t.template_code || !later.has(t.template_code))).sort(order)
    const pick = ready[0] ?? mine.filter((t) => !t.is_readiness).sort(order)[0] ?? mine.filter((t) => t.is_readiness).sort(order)[0]
    if (pick) next.set(e.id, pick)
  }
  return { next, isLoading: tasks.isLoading }
}
