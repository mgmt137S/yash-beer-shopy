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

create or replace function private.refresh_daily_analytics_snapshot(
  p_business_date date default (((clock_timestamp() at time zone 'Asia/Kolkata')::date)-1)
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_row private.daily_analytics_snapshots%rowtype;
  v_start timestamptz := (p_business_date::timestamp at time zone 'Asia/Kolkata');
  v_end timestamptz := ((p_business_date+1)::timestamp at time zone 'Asia/Kolkata');
begin
  if p_business_date is null then
    raise exception 'Business date is required';
  end if;

  with current_stock as (
    select product_id,coalesce(sum(quantity),0)::bigint as current_units
    from public.inventory_balances
    group by product_id
  ),
  movement_deltas as (
    select sm.id,sm.product_id,sm.created_at,
      case
        when sm.from_location is null and sm.to_location is not null then sm.quantity
        when sm.from_location is not null and sm.to_location is null then -sm.quantity
        else 0
      end::bigint as delta
    from public.stock_movements sm
  ),
  opening_stock as (
    select p.id as product_id,
      coalesce(cs.current_units,0)-coalesce(sum(md.delta) filter(where md.created_at>=v_start),0) as start_units,
      coalesce(cs.current_units,0)=coalesce(sum(md.delta),0) as ledger_reliable
    from public.products p
    left join current_stock cs on cs.product_id=p.id
    left join movement_deltas md on md.product_id=p.id
    group by p.id,cs.current_units
  ),
  timeline as (
    select os.product_id,v_start as event_at,0 as event_order,null::uuid as movement_id,
      os.start_units as stock_after
    from opening_stock os
    union all
    select md.product_id,md.created_at,1,md.id,
      os.start_units+sum(md.delta) over(
        partition by md.product_id order by md.created_at,md.id
        rows between unbounded preceding and current row
      ) as stock_after
    from movement_deltas md
    join opening_stock os on os.product_id=md.product_id
    where md.created_at>=v_start and md.created_at<v_end and md.delta<>0
  ),
  intervals as (
    select t.product_id,t.event_at,t.stock_after,
      lead(t.event_at,1,v_end) over(
        partition by t.product_id order by t.event_at,t.event_order,t.movement_id
      ) as next_at
    from timeline t
  ),
  availability as (
    select product_id,
      greatest(0,least(1440,round(sum(
        case when stock_after>0
          then extract(epoch from (next_at-event_at))/60
          else 0
        end
      ))))::integer as available_minutes
    from intervals
    group by product_id
  ),
  completed_sales as (
    select s.id,s.total_amount,s.total_cost
    from public.sales s
    where s.status='completed'
      and s.created_at>=v_start and s.created_at<v_end
  ),
  product_totals as (
    select i.product_id,p.name,
      sum(i.quantity)::bigint as units,
      sum(i.line_total)::numeric(14,2) as sales,
      sum(i.line_total-i.line_cost)::numeric(14,2) as profit
    from public.sale_items i
    join completed_sales s on s.id=i.sale_id
    join public.products p on p.id=i.product_id
    group by i.product_id,p.name
  ),
  product_analytics as (
    select p.id as product_id,p.name,
      coalesce(pt.units,0)::bigint as units,
      coalesce(pt.sales,0)::numeric(14,2) as sales,
      coalesce(pt.profit,0)::numeric(14,2) as profit,
      case when os.ledger_reliable then coalesce(a.available_minutes,0) else null end as availability_minutes,
      os.ledger_reliable as availability_reliable
    from public.products p
    join opening_stock os on os.product_id=p.id
    left join product_totals pt on pt.product_id=p.id
    left join availability a on a.product_id=p.id
  )
  insert into private.daily_analytics_snapshots(
    business_date,sales,cost_of_goods_sold,gross_profit,expenses,transactions,units,product_summary,updated_at
  )
  select p_business_date,
    coalesce((select sum(total_amount) from completed_sales),0),
    coalesce((select sum(total_cost) from completed_sales),0),
    coalesce((select sum(total_amount-total_cost) from completed_sales),0),
    coalesce((select sum(e.amount) from public.expenses e where e.expense_date=p_business_date),0),
    (select count(*) from completed_sales),
    coalesce((select sum(i.quantity) from public.sale_items i join completed_sales s on s.id=i.sale_id),0),
    coalesce((
      select jsonb_agg(jsonb_build_object(
        'product_id',pa.product_id,
        'name',pa.name,
        'units',pa.units,
        'sales',pa.sales,
        'profit',pa.profit,
        'availability_minutes',pa.availability_minutes,
        'availability_reliable',pa.availability_reliable
      ) order by pa.sales desc,pa.name)
      from product_analytics pa
    ),'[]'::jsonb),
    clock_timestamp()
  on conflict(business_date) do update set
    sales=excluded.sales,
    cost_of_goods_sold=excluded.cost_of_goods_sold,
    gross_profit=excluded.gross_profit,
    expenses=excluded.expenses,
    transactions=excluded.transactions,
    units=excluded.units,
    product_summary=excluded.product_summary,
    updated_at=clock_timestamp()
  returning * into v_row;

  delete from private.daily_analytics_snapshots
  where business_date < p_business_date-13;

  return jsonb_build_object(
    'business_date',v_row.business_date,
    'sales',v_row.sales,
    'cost_of_goods_sold',v_row.cost_of_goods_sold,
    'gross_profit',v_row.gross_profit,
    'expenses',v_row.expenses,
    'transactions',v_row.transactions,
    'units',v_row.units,
    'product_summary',v_row.product_summary
  );
end;
$function$;

create or replace function private.get_stock_coverage_forecast()
returns jsonb
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  v_today date := (clock_timestamp() at time zone 'Asia/Kolkata')::date;
  v_first_valid_date date;
  v_result jsonb;
begin
  if (select auth.uid()) is null or not exists (
    select 1 from public.profiles where id=(select auth.uid())
  ) then
    raise exception 'Not authorized' using errcode='42501';
  end if;

  select (min((s.created_at at time zone 'Asia/Kolkata')::date)+1)
  into v_first_valid_date
  from public.sales s;

  with analytics as (
    select
      (item->>'product_id')::uuid as product_id,
      snap.business_date,
      extract(dow from snap.business_date)::integer as weekday,
      coalesce((item->>'units')::numeric,0) as units,
      nullif(item->>'availability_minutes','')::numeric as availability_minutes,
      coalesce((item->>'availability_reliable')::boolean,false) as availability_reliable
    from private.daily_analytics_snapshots snap
    cross join lateral jsonb_array_elements(snap.product_summary) item
    where snap.business_date>=coalesce(v_first_valid_date,v_today)
      and snap.business_date<v_today
  ),
  valid_days as (
    select product_id,business_date,weekday,
      case
        when availability_minutes>=1440 then units
        when availability_minutes>0 then units*1440/availability_minutes
        else null
      end as normalized_units
    from analytics
    where availability_reliable=true and availability_minutes>0
  ),
  overall_rates as (
    select product_id,count(*)::integer as valid_days,
      avg(normalized_units)::numeric(14,4) as average_daily_units
    from valid_days
    group by product_id
  ),
  weekday_rates as (
    select product_id,weekday,count(*)::integer as sample_days,
      avg(normalized_units)::numeric(14,4) as average_daily_units
    from valid_days
    group by product_id,weekday
  ),
  future_days as (
    select generate_series(v_today,v_today+365,interval '1 day')::date as forecast_date
  ),
  expected_demand as (
    select p.id as product_id,fd.forecast_date,
      coalesce(w.average_daily_units,o.average_daily_units,0)::numeric(14,4) as expected_units
    from public.products p
    cross join future_days fd
    left join overall_rates o on o.product_id=p.id
    left join weekday_rates w on w.product_id=p.id
      and w.weekday=extract(dow from fd.forecast_date)::integer
      and w.sample_days>=2
    where p.is_active=true
  ),
  cumulative_demand as (
    select ed.product_id,ed.forecast_date,ed.expected_units,
      sum(ed.expected_units) over(partition by ed.product_id order by ed.forecast_date) as cumulative_units
    from expected_demand ed
  ),
  demand_with_previous as (
    select cd.*,(cd.cumulative_units-cd.expected_units) as previous_units
    from cumulative_demand cd
  ),
  stock as (
    select p.id as product_id,
      coalesce(sum(b.quantity) filter(where b.location::text='godown'),0)::bigint as godown_units,
      coalesce(sum(b.quantity) filter(where b.location::text='fridge'),0)::bigint as fridge_units
    from public.products p
    left join public.inventory_balances b on b.product_id=p.id
    group by p.id
  ),
  cover as (
    select d.product_id,
      min(
        (d.forecast_date-v_today)::numeric
        + greatest(0,s.godown_units-d.previous_units)/nullif(d.expected_units,0)
      ) filter(where d.expected_units>0 and d.cumulative_units>=s.godown_units) as days_to_stockout
    from demand_with_previous d
    join stock s on s.product_id=d.product_id
    group by d.product_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'product_id',p.id,
    'name',p.name,
    'godown_units',s.godown_units,
    'fridge_units',s.fridge_units,
    'valid_days',coalesce(o.valid_days,0),
    'average_daily_units',coalesce(o.average_daily_units,0),
    'days_to_stockout',case when s.godown_units<=0 then 0 else c.days_to_stockout end,
    'confidence',case when coalesce(o.valid_days,0)>=14 then 'established'
                      when coalesce(o.valid_days,0)>0 then 'provisional'
                      else 'insufficient' end
  ) order by p.name),'[]'::jsonb)
  into v_result
  from public.products p
  join stock s on s.product_id=p.id
  left join overall_rates o on o.product_id=p.id
  left join cover c on c.product_id=p.id
  where p.is_active=true;

  return v_result;
end;
$function$;

revoke all on function private.get_stock_coverage_forecast() from public,anon;
grant execute on function private.get_stock_coverage_forecast() to authenticated;

create or replace function public.get_stock_coverage_forecast()
returns jsonb
language sql
stable
security invoker
set search_path to ''
as $function$
  select private.get_stock_coverage_forecast();
$function$;

revoke all on function public.get_stock_coverage_forecast() from public,anon;
grant execute on function public.get_stock_coverage_forecast() to authenticated;
