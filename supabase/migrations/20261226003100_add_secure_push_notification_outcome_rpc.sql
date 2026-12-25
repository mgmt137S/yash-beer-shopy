create or replace function private.record_push_notification_outcome(
  p_sale_id uuid,
  p_status text,
  p_sent integer,
  p_failed integer,
  p_error text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if (select auth.uid()) is null or not exists (
    select 1 from public.profiles
    where id=(select auth.uid()) and role in ('super_admin','management')
  ) then
    raise exception 'Shop staff access required' using errcode='42501';
  end if;

  if p_status not in ('sent','partial','failed') then
    raise exception 'Invalid notification status' using errcode='22023';
  end if;
  if p_sent is null or p_sent<0 or p_failed is null or p_failed<0 then
    raise exception 'Invalid notification counts' using errcode='22023';
  end if;

  update private.push_notification_outbox
  set status=p_status,
      attempts=attempts+1,
      last_attempt_at=clock_timestamp(),
      sent_count=p_sent,
      failed_count=p_failed,
      last_error=nullif(left(coalesce(p_error,''),500),''),
      delivered_at=case when p_status='sent' then clock_timestamp() else null end,
      next_attempt_at=case when p_status='sent' then next_attempt_at
        else clock_timestamp()+make_interval(secs=>least(3600, greatest(30, (attempts+1)*60))) end,
      locked_at=null
  where sale_id=p_sale_id
    and exists(select 1 from public.sales s where s.id=p_sale_id and s.status='completed');

  return found;
end;
$function$;

create or replace function public.record_push_notification_outcome(
  p_sale_id uuid,
  p_status text,
  p_sent integer,
  p_failed integer,
  p_error text default null
)
returns boolean
language sql
set search_path = ''
as $function$
  select private.record_push_notification_outcome(p_sale_id,p_status,p_sent,p_failed,p_error);
$function$;

revoke all on function private.record_push_notification_outcome(uuid,text,integer,integer,text) from public, anon;
grant execute on function private.record_push_notification_outcome(uuid,text,integer,integer,text) to authenticated;
revoke all on function public.record_push_notification_outcome(uuid,text,integer,integer,text) from public, anon;
grant execute on function public.record_push_notification_outcome(uuid,text,integer,integer,text) to authenticated;
