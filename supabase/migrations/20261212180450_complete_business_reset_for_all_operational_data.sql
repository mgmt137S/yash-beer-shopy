create or replace function private.reset_business_data(p_confirmation text)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_epoch uuid:=gen_random_uuid();
  v_counts jsonb;
begin
  if not exists(select 1 from public.profiles where id=(select auth.uid()) and role='super_admin') then
    raise exception 'Only Super Admin can reset business data';
  end if;
  if p_confirmation is distinct from 'RESET YASH BEER SHOP DATA' then
    raise exception 'Type RESET YASH BEER SHOP DATA exactly to confirm';
  end if;

  select jsonb_build_object(
    'sales',(select count(*) from public.sales),
    'sale_items',(select count(*) from public.sale_items),
    'expenses',(select count(*) from public.expenses),
    'purchases',(select count(*) from public.purchases),
    'stock_movements',(select count(*) from public.stock_movements),
    'complimentary_entries',(select count(*) from public.complimentary_entries),
    'fridge_transfer_batches',(select count(*) from private.fridge_transfer_batches),
    'daily_analytics_snapshots',(select count(*) from private.daily_analytics_snapshots),
    'scanner_events',(select count(*) from public.scanner_events),
    'fridge_daily_openings',(select count(*) from public.fridge_daily_openings),
    'sale_cancellations',(select count(*) from private.sale_cancellations),
    'cancelled_scan_keys',(select count(*) from private.cancelled_scan_keys),
    'profit_ledger',(select count(*) from private.profit_ledger)
  ) into v_counts;

  delete from private.sale_cancellations;
  delete from private.cancelled_scan_keys;
  delete from private.profit_ledger;
  delete from public.sale_items;
  delete from public.sales;
  delete from public.expenses;
  delete from public.purchases;
  delete from public.complimentary_entries;
  delete from public.stock_movements;
  delete from private.fridge_transfer_batches;
  delete from private.daily_analytics_snapshots;
  delete from public.scanner_events;
  delete from public.fridge_daily_openings;

  update public.inventory_balances set quantity=0,updated_at=clock_timestamp();

  update public.profit_settings
  set baseline_amount=0,effective_from=clock_timestamp(),updated_at=clock_timestamp(),updated_by=(select auth.uid())
  where id=true;

  update public.system_setup
  set initialized=false,starting_date=null,initialized_by=null,initialized_at=null,data_epoch=v_epoch
  where id=true;

  update public.fridge_settings
  set setup_complete=false,complimentary_stock=0,updated_at=clock_timestamp(),updated_by=(select auth.uid())
  where id=true;

  insert into public.audit_logs(actor_id,action,entity_type,details)
  values(
    (select auth.uid()),'business_data_reset','business_data',
    jsonb_build_object('cleared',v_counts,'new_data_epoch',v_epoch,'catalogue_preserved',true,'configuration_preserved',true,'audit_history_preserved',true)
  );

  return jsonb_build_object(
    'reset',true,'data_epoch',v_epoch,'cleared',v_counts,
    'preserved',jsonb_build_array(
      'products','barcodes','prices','case_capacity','profiles','auth',
      'scanner_settings','fridge_reminder_settings','storage_images',
      'push_subscriptions','audit_logs'
    ),
    'remaining_cancelled_scan_markers',(select count(*) from private.cancelled_scan_keys)
  );
end;
$function$;

revoke all on function private.reset_business_data(text) from public,anon;
grant execute on function private.reset_business_data(text) to authenticated;

create or replace function public.reset_business_data(p_confirmation text)
returns jsonb
language sql
security invoker
set search_path to ''
as $function$
  select private.reset_business_data(p_confirmation);
$function$;

revoke all on function public.reset_business_data(text) from public,anon;
grant execute on function public.reset_business_data(text) to authenticated;