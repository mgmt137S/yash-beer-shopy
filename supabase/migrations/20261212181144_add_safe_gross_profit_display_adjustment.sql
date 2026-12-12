alter table public.profit_settings
  add column if not exists display_adjustment_percent numeric(5,2) not null default 0;

do $block$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid='public.profit_settings'::regclass
      and conname='profit_settings_display_adjustment_percent_check'
  ) then
    alter table public.profit_settings
      add constraint profit_settings_display_adjustment_percent_check
      check (display_adjustment_percent in (0,10,20,30,40,50,60));
  end if;
end
$block$;

create or replace function private.get_gross_profit_display()
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_actual numeric(14,2);
  v_percent numeric(5,2);
begin
  if (select auth.uid()) is null or not exists (
    select 1 from public.profiles where id=(select auth.uid())
  ) then
    raise exception 'Not authorized' using errcode='42501';
  end if;

  select coalesce(sum(amount),0)::numeric(14,2)
  into v_actual
  from private.profit_ledger
  where event_type in ('sale_profit','sale_reversal')
     or (event_type='manual_adjustment' and coalesce(note,'') not like 'One-time total profit adjustment of %');

  select coalesce(display_adjustment_percent,0)
  into v_percent
  from public.profit_settings
  where id=true;

  v_percent := coalesce(v_percent,0);
  return jsonb_build_object(
    'actual_gross_profit',v_actual,
    'adjustment_percent',v_percent,
    'adjusted_gross_profit',round(v_actual*(1+v_percent/100),2)
  );
end;
$function$;

create or replace function private.set_gross_profit_display_adjustment(p_percent numeric)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_previous numeric(5,2);
  v_result jsonb;
begin
  if (select auth.uid()) is null or not exists (
    select 1 from public.profiles
    where id=(select auth.uid()) and role='super_admin'
  ) then
    raise exception 'Only Super Admin can change the gross profit display setting' using errcode='42501';
  end if;

  if p_percent is null or p_percent not in (0,10,20,30,40,50,60) then
    raise exception 'Choose one of the allowed percentages: 0, 10, 20, 30, 40, 50 or 60' using errcode='22023';
  end if;

  select coalesce(display_adjustment_percent,0)
  into v_previous
  from public.profit_settings
  where id=true
  for update;

  insert into public.profit_settings(id,display_adjustment_percent,updated_at,updated_by)
  values(true,p_percent,clock_timestamp(),(select auth.uid()))
  on conflict(id) do update
    set display_adjustment_percent=excluded.display_adjustment_percent,
        updated_at=clock_timestamp(),
        updated_by=(select auth.uid());

  insert into public.audit_logs(actor_id,action,entity_type,details)
  values(
    (select auth.uid()),
    'gross_profit_display_adjustment_changed',
    'profit_settings',
    jsonb_build_object('previous_percentage',coalesce(v_previous,0),'selected_percentage',p_percent)
  );

  select private.get_gross_profit_display() into v_result;
  return v_result;
end;
$function$;

revoke all on function private.get_gross_profit_display() from public,anon;
grant execute on function private.get_gross_profit_display() to authenticated;
revoke all on function private.set_gross_profit_display_adjustment(numeric) from public,anon;
grant execute on function private.set_gross_profit_display_adjustment(numeric) to authenticated;

create or replace function public.get_gross_profit_display()
returns jsonb
language sql
stable
security invoker
set search_path to ''
as $function$
  select private.get_gross_profit_display();
$function$;

create or replace function public.set_gross_profit_display_adjustment(p_percent numeric)
returns jsonb
language sql
security invoker
set search_path to ''
as $function$
  select private.set_gross_profit_display_adjustment(p_percent);
$function$;

revoke all on function public.get_gross_profit_display() from public,anon;
grant execute on function public.get_gross_profit_display() to authenticated;
revoke all on function public.set_gross_profit_display_adjustment(numeric) from public,anon;
grant execute on function public.set_gross_profit_display_adjustment(numeric) to authenticated;
