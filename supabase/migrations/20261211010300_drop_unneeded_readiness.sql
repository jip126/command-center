-- Patrick (2026-12-11): no registered agent, no operating agreement, and no
-- business licenses or permits. Take them off every readiness checklist, for
-- existing businesses and new ones. Document types stay; uploading one of those
-- documents just no longer checks anything off (complete_readiness is a no-op
-- for a code with no task).

-- Clear any bell notifications raised for these items (task:<id>:<date>).
delete from public.notifications n
 using public.tasks t
 where t.template_code in ('registered_agent', 'operating_agreement', 'licenses_permits')
   and n.kind = 'task'
   and n.dedupe_key like 'task:' || t.id || ':%';

delete from public.tasks where template_code in ('registered_agent', 'operating_agreement', 'licenses_permits');
delete from public.readiness_templates where code in ('registered_agent', 'operating_agreement', 'licenses_permits');
