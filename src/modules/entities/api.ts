import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { db } from '../../lib/supabase'
import type { EntityType, Identifier, LegalEntity, OwnershipInterest, Party, Registration } from './types'
import { byBusinessName } from './types'

async function unwrap<T>(p: PromiseLike<{ data: T | null; error: { message: string } | null }>): Promise<T> {
  const { data, error } = await p
  if (error) throw new Error(error.message)
  return data as T
}

export const useEntities = () =>
  useQuery({
    queryKey: ['entities'],
    queryFn: async () => (await unwrap<LegalEntity[]>(db().from('legal_entities').select('*'))).sort(byBusinessName),
  })

export const useEntity = (id: string | undefined) =>
  useQuery({
    queryKey: ['entity', id],
    enabled: !!id,
    queryFn: () => unwrap<LegalEntity>(db().from('legal_entities').select('*').eq('id', id!).single()),
  })

export const useEntityTypes = () =>
  useQuery({
    queryKey: ['entity_types'],
    staleTime: Infinity,
    queryFn: () => unwrap<EntityType[]>(db().from('entity_types').select('id, code, name').order('name')),
  })

export function useCreateEntity() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { legal_name: string; stage: string; formation_status: string; entity_type_code: string | null;
                      jurisdiction: string | null; formation_date: string | null }) =>
      unwrap<string>(db().rpc('create_legal_entity', {
        p_legal_name: v.legal_name,
        p_stage: v.stage,
        p_formation_status: v.formation_status,
        p_entity_type_code: v.entity_type_code,
        p_formation_jurisdiction: v.jurisdiction,
        p_formation_date: v.formation_date,
      })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['entities'] }),
  })
}

export function useUpdateEntity(id: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (patch: Partial<LegalEntity>) =>
      unwrap(db().from('legal_entities').update(patch).eq('id', id).select().single()),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['entity', id] })
      void qc.invalidateQueries({ queryKey: ['entities'] })
    },
  })
}

export const useIdentifiers = (entityId: string) =>
  useQuery({
    queryKey: ['identifiers', entityId],
    queryFn: () => unwrap<Identifier[]>(db().from('entity_identifiers').select('*').eq('entity_id', entityId).order('kind')),
  })

export function useAddIdentifier(entityId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { kind: string; value: string; jurisdiction: string | null }) =>
      unwrap(db().from('entity_identifiers').insert({ ...v, entity_id: entityId })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['identifiers', entityId] }),
  })
}

export const useRegistrations = (entityId?: string) =>
  useQuery({
    queryKey: ['registrations', entityId ?? 'all'],
    queryFn: () => {
      let q = db().from('jurisdiction_registrations').select('*')
      if (entityId) q = q.eq('entity_id', entityId)
      return unwrap<Registration[]>(q.order('jurisdiction').order('kind'))
    },
  })

export function useSaveRegistration(entityId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: Partial<Registration>) =>
      v.id
        ? unwrap(db().from('jurisdiction_registrations').update(v).eq('id', v.id))
        : unwrap(db().from('jurisdiction_registrations').insert({ ...v, entity_id: entityId })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['registrations'] }),
  })
}

export const useParties = () =>
  useQuery({
    queryKey: ['parties'],
    queryFn: () => unwrap<Party[]>(db().from('parties').select('id, kind, display_name').order('display_name')),
  })

export function useAddPerson() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (name: string) => {
      const { data: u } = await db().auth.getUser()
      return unwrap<Party>(db().from('parties').insert({ kind: 'person', display_name: name, created_by: u.user?.id })
        .select('id, kind, display_name').single())
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['parties'] }),
  })
}

export const useOwnership = (entityId: string) =>
  useQuery({
    queryKey: ['ownership', entityId],
    queryFn: () => unwrap<OwnershipInterest[]>(db().from('ownership_interests').select('*')
      .eq('owned_entity_id', entityId).order('effective_from', { ascending: false })),
  })

export function useAddOwnership(entityId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { owner_party_id: string; economic_pct: string; voting_pct: string | null;
                      interest_class: string; effective_from: string; notes: string | null }) =>
      unwrap(db().from('ownership_interests').insert({ ...v, owned_entity_id: entityId })),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['ownership', entityId] }),
  })
}

export function useCloseOwnership(entityId: string) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { id: string; effective_to: string }) =>
      unwrap(db().from('ownership_interests').update({ effective_to: v.effective_to }).eq('id', v.id)),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['ownership', entityId] }),
  })
}
