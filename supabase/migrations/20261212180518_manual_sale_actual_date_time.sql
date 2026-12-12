create or replace function private.snapshot_fridge_daily_opening_for_date(
  p_business_date date,
  p_add_to_existing integer default 0
)
returns void
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_start timestamptz := (p_business_date::timestamp at time zone 'Asia/Kolkata');
  v_current_stock integer;
  v_net_movement integer;
  v_complimentary integer;
begin
  if p_business_date is null then raise exception 'Business date is required'; end if;
  if not exists(select 1 from public.fridge_settings where id=true and setup_complete=true) then return; end if;
  select coalesce(sum(b.quantity) filter(where b.location='fridge'),0)::integer into v_current_stock
  from public.inventory_balances b;
  select coalesce(sum(case when sm.to_location='fridge' then sm.quantity when sm.from_location='fridge' then -sm.quantity else 0 end),0)::integer
  into v_net_movement from public.stock_movements sm where sm.created_at>=v_start;
  select coalesce(s.complimentary_stock,0)::integer into v_complimentary from public.fridge_settings s where s.id=true;
  insert into public.fridge_daily_openings(business_date,opening_stock,complimentary_stock,created_by)
  values(p_business_date,greatest(0,v_current_stock-v_net_movement),v_complimentary,(select auth.uid()))
  on conflict(business_date) do update
    set opening_stock=public.fridge_daily_openings.opening_stock+greatest(0,coalesce(p_add_to_existing,0));
end;
$function$;

revoke all on function private.snapshot_fridge_daily_opening_for_date(date,integer) from public,anon,authenticated;

create or replace function private.record_manual_sale_at_hour(
  p_product_id uuid,
  p_quantity integer,
  p_sold_at timestamptz,
  p_idempotency_key uuid,
  p_data_epoch uuid
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  p public.products%rowtype;
  s public.sales%rowtype;
  v_sale uuid;
  v_total numeric(14,2);
  v_cost numeric(14,2);
  v_epoch uuid;
  v_recorded_at timestamptz:=clock_timestamp();
  v_sold_date date;
begin
  if not exists(select 1 from public.profiles where id=(select auth.uid()) and role='super_admin') then
    raise exception 'Only Super Admin can record manual sales';
  end if;
  if p_quantity is null or p_quantity<=0 or p_quantity>100000 or p_sold_at is null or p_idempotency_key is null then
    raise exception 'Enter a valid quantity, actual sale date/time and unique transaction ID';
  end if;
  if p_sold_at>v_recorded_at then raise exception 'Manual sale date/time cannot be in the future'; end if;
  v_sold_date:=(p_sold_at at time zone 'Asia/Kolkata')::date;
  select data_epoch into v_epoch from public.system_setup where id=true for share;
  if p_data_epoch is null or p_data_epoch is distinct from v_epoch then
    raise exception 'Business period has changed; reload the app before recording this sale';
  end if;
  if not (select initialized from public.system_setup where id=true) or not (select setup_complete from public.fridge_settings where id=true) then
    raise exception 'Opening stock setup is not complete';
  end if;
  insert into public.sales(idempotency_key,total_amount,total_cost,actor_id,created_at,recorded_at,status,source)
  values(p_idempotency_key,0,0,(select auth.uid()),p_sold_at,v_recorded_at,'completed','manual')
  on conflict(idempotency_key) do nothing
  returning id into v_sale;
  if v_sale is null then
    select * into s from public.sales where idempotency_key=p_idempotency_key;
    return jsonb_build_object('duplicate',true,'sale_id',s.id,'amount',s.total_amount,'status',s.status,'sold_at',s.created_at,'recorded_at',s.recorded_at,'source','manual');
  end if;
  select * into p from public.products where id=p_product_id and is_active=true;
  if not found then raise exception 'Select an active beer'; end if;
  update public.inventory_balances set quantity=quantity-p_quantity,updated_at=clock_timestamp()
  where product_id=p.id and location='fridge' and quantity>=p_quantity;
  if not found then raise exception 'Insufficient Fridge stock for %',p.name; end if;
  v_total:=round(p.selling_price*p_quantity,2);
  v_cost:=round(p.purchase_cost*p_quantity,2);
  insert into public.sale_items(sale_id,product_id,quantity,selling_price_snapshot,purchase_cost_snapshot,line_total,line_cost)
  values(v_sale,p.id,p_quantity,p.selling_price,p.purchase_cost,v_total,v_cost);
  update public.sales set total_amount=v_total,total_cost=v_cost where id=v_sale;
  insert into public.stock_movements(product_id,from_location,quantity,movement_type,reference_id,notes,actor_id,created_at)
  values(p.id,'fridge',p_quantity,'sale',v_sale,'Manual sale · actual date/time',(select auth.uid()),p_sold_at);
  insert into private.profit_ledger(event_key,event_type,sale_id,amount,note,actor_id)
  values('sale-profit:'||v_sale::text,'sale_profit',v_sale,round(v_total-v_cost,2),'Manual sale profit',(select auth.uid()))
  on conflict do nothing;
  perform private.snapshot_fridge_daily_opening_for_date(v_sold_date,p_quantity);
  return jsonb_build_object('duplicate',false,'sale_id',v_sale,'amount',v_total,'cost',v_cost,'product',p.name,'status','completed','source','manual','sold_at',p_sold_at,'recorded_at',v_recorded_at);
end;
$function$;