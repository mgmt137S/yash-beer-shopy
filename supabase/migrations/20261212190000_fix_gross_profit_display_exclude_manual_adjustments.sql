create or replace function private.get_gross_profit_display()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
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

  -- Gross profit must come only from completed sale profit and reversals.
  -- Manual total-profit baselines/adjustments are not sales gross profit.
  select coalesce(sum(amount),0)::numeric(14,2)
  into v_actual
  from private.profit_ledger
  where event_type in ('sale_profit','sale_reversal');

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
