-- Migration #26 (M9.5): Plan hub summary (LOCAL ONLY until approved; forward-only). Read-only; any ACTIVE member.
--
-- get_trip_plan_summary(p_trip_id, p_today date default current_date) returns jsonb:
--   {activities:{total,completed,estimated_total_minor},
--    personal_packing:{total,packed}  (the CALLER's own list only),
--    shared_packing:{total,packed},
--    tasks:{open,overdue,assigned_to_me,completed}  (overdue = open and due_date < p_today; assigned_to_me = open tasks assigned to caller),
--    polls:{open,closed,awaiting_my_vote}}
-- Errors: not_authenticated (28000), trip_not_found.
create function public.get_trip_plan_summary(p_trip_id uuid, p_today date default current_date)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_ctx public.trip_members := public.plan_context(p_trip_id, false);
  v_today date := coalesce(p_today, current_date);
begin
  return jsonb_build_object(
    'activities', (select jsonb_build_object('total', count(*), 'completed', count(*) filter (where a.completed),
                          'estimated_total_minor', coalesce(sum(a.estimated_cost_minor), 0))
                     from public.trip_activities a where a.trip_id = p_trip_id),
    'personal_packing', (select jsonb_build_object('total', count(*), 'packed', count(*) filter (where i.packed))
                           from public.personal_packing_items i where i.trip_id = p_trip_id and i.user_id = v_ctx.user_id),
    'shared_packing', (select jsonb_build_object('total', count(*), 'packed', count(*) filter (where i.packed))
                         from public.shared_packing_items i where i.trip_id = p_trip_id),
    'tasks', (select jsonb_build_object('open', count(*) filter (where not t.completed),
                        'overdue', count(*) filter (where not t.completed and t.due_date < v_today),
                        'assigned_to_me', count(*) filter (where not t.completed and t.assigned_member_id = v_ctx.id),
                        'completed', count(*) filter (where t.completed))
                from public.trip_tasks t where t.trip_id = p_trip_id),
    'polls', (select jsonb_build_object('open', count(*) filter (where p.status = 'open'), 'closed', count(*) filter (where p.status = 'closed'),
                       'awaiting_my_vote', count(*) filter (where p.status = 'open' and not exists
                          (select 1 from public.trip_poll_votes v where v.poll_id = p.id and v.user_id = v_ctx.user_id)))
                from public.trip_polls p where p.trip_id = p_trip_id));
end;
$$;
revoke all on function public.get_trip_plan_summary(uuid, date) from public, anon;
grant execute on function public.get_trip_plan_summary(uuid, date) to authenticated;
