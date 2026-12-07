-- YASH BEER SHOP database migration: complete schema and routines.
-- Applied to Supabase project ggcryfbrmvdgaslwdife on 2026-12-07.
-- Re-applying on that existing project would create duplicate objects; this file
-- is the baseline migration for a new database only.
-- This is the exact SQL foundation that was applied via the Supabase migration API.
-- See the linked repository commit history for deployment/config updates.

create extension if not exists pgcrypto;
create type public.shop_role as enum ('super_admin','management');
create type public.stock_location as enum ('godown','fridge');

create table public.profiles(id uuid primary key references auth.users(id) on delete cascade,email text not null unique,role public.shop_role not null default 'management',created_at timestamptz not null default now());
create table public.products(id uuid primary key default gen_random_uuid(),name text not null,brand text not null,size_ml integer not null check(size_ml>0),unit_label text not null default 'bottle',selling_price numeric(12,2) not null check(selling_price>=0),purchase_cost numeric(12,2) not null check(purchase_cost>=0),barcode text not null unique check(barcode ~ '^[0-9]+$'),case_capacity integer not null check(case_capacity>0),fridge_low_stock integer not null default 12 check(fridge_low_stock>=0),fridge_reorder_stock integer not null default 6 check(fridge_reorder_stock>=0),godown_low_stock integer not null default 24 check(godown_low_stock>=0),godown_reorder_stock integer not null default 12 check(godown_reorder_stock>=0),image_url text,is_active boolean not null default true,created_at timestamptz not null default now(),updated_at timestamptz not null default now(),unique(brand,size_ml));
create table public.inventory_balances(product_id uuid not null references public.products(id),location public.stock_location not null,quantity integer not null default 0 check(quantity>=0),updated_at timestamptz not null default now(),primary key(product_id,location));
create table public.stock_movements(id uuid primary key default gen_random_uuid(),product_id uuid not null references public.products(id),from_location public.stock_location,to_location public.stock_location,quantity integer not null check(quantity>0),movement_type text not null check(movement_type in ('opening','purchase','transfer','sale','adjustment','wastage')),reference_id uuid,notes text,actor_id uuid references auth.users(id),created_at timestamptz not null default now());
create index stock_movements_product_time_idx on public.stock_movements(product_id,created_at desc);
create table public.purchases(id uuid primary key default gen_random_uuid(),product_id uuid not null references public.products(id),quantity integer not null check(quantity>0),unit_cost numeric(12,2) not null check(unit_cost>=0),supplier text,invoice_reference text,purchase_date date not null default (now() at time zone 'Asia/Kolkata')::date,notes text,actor_id uuid references auth.users(id),created_at timestamptz not null default now());
create table public.sales(id uuid primary key default gen_random_uuid(),idempotency_key uuid not null unique,total_amount numeric(12,2) not null check(total_amount>=0),total_cost numeric(12,2) not null check(total_cost>=0),actor_id uuid references auth.users(id),created_at timestamptz not null default now());
create index sales_created_at_idx on public.sales(created_at desc);
create table public.sale_items(id uuid primary key default gen_random_uuid(),sale_id uuid not null references public.sales(id) on delete restrict,product_id uuid not null references public.products(id),quantity integer not null check(quantity>0),selling_price_snapshot numeric(12,2) not null,purchase_cost_snapshot numeric(12,2) not null,line_total numeric(12,2) not null,line_cost numeric(12,2) not null);
create index sale_items_sale_idx on public.sale_items(sale_id);
create table public.expenses(id uuid primary key default gen_random_uuid(),amount numeric(12,2) not null check(amount>0),category text not null check(category in ('electricity','rent','transport','staff','other')),description text,expense_date date not null default (now() at time zone 'Asia/Kolkata')::date,actor_id uuid references auth.users(id),created_at timestamptz not null default now());
create index expenses_date_idx on public.expenses(expense_date);
create table public.system_setup(id boolean primary key default true check(id),initialized boolean not null default false,starting_date date,initialized_by uuid references auth.users(id),initialized_at timestamptz);
insert into public.system_setup(id) values(true);
create table public.scanner_settings(id boolean primary key default true check(id),enabled boolean not null default false,auto_sale boolean not null default false,sound_enabled boolean not null default true,auto_focus boolean not null default true,success_notifications boolean not null default true,input_mode text not null default 'keyboard_wedge' check(input_mode in ('keyboard_wedge','manual')),prefix text not null default '',suffix text not null default 'Enter' check(suffix in ('Enter','Tab','None')),completion_timeout_ms integer not null default 120 check(completion_timeout_ms between 30 and 2000),min_length integer not null default 8 check(min_length between 1 and 64),max_length integer not null default 18 check(max_length between 1 and 64),updated_at timestamptz not null default now(),updated_by uuid references auth.users(id));
insert into public.scanner_settings(id) values(true);
create table public.scanner_events(id uuid primary key default gen_random_uuid(),event_type text not null,barcode text,product_id uuid references public.products(id),details jsonb not null default '{}'::jsonb,actor_id uuid references auth.users(id),created_at timestamptz not null default now());
create index scanner_events_created_at_idx on public.scanner_events(created_at desc);
create table public.audit_logs(id uuid primary key default gen_random_uuid(),actor_id uuid references auth.users(id),action text not null,entity_type text not null,entity_id uuid,details jsonb not null default '{}'::jsonb,created_at timestamptz not null default now());
create index audit_logs_created_at_idx on public.audit_logs(created_at desc);

insert into public.products(name,brand,size_ml,unit_label,selling_price,purchase_cost,barcode,case_capacity) values
('Tuborg 650 ml','Tuborg',650,'bottle',215,189.20,'8906018946823',12),
('Tuborg 500 ml','Tuborg',500,'bottle',170,147.25,'8906018940104',24),
('Kingfisher 650 ml','Kingfisher',650,'bottle',210,184.60,'8905002001005',12),
('Kingfisher 500 ml','Kingfisher',500,'bottle',170,147.75,'8905002001029',24),
('London Pilsner 500 ml','London Pilsner',500,'bottle',125,106.30,'8905002039022',24),
('Haywards 2000 650 ml','Haywards 2000',650,'bottle',175,152.30,'8902246000917',12),
('Haywards 2000 500 ml','Haywards 2000',500,'bottle',135,115.30,'8902246001341',24),
('Haywards 5000 500 ml','Haywards 5000',500,'bottle',145,124.60,'8902246000023',24),
('Budweiser 650 ml','Budweiser',650,'bottle',270,240,'8902246004663',12),
('Budweiser 500 ml','Budweiser',500,'bottle',210,184,'8902246004670',24),
('Carlsberg 650 ml','Carlsberg',650,'bottle',270,240,'8906018942955',12),
('Carlsberg 500 ml','Carlsberg',500,'bottle',210,184,'8906018940142',24),
('Orange 180 ml','Orange',180,'pack',80,59.54,'8906155372721',48);
insert into public.inventory_balances(product_id,location,quantity)
select id,'godown'::public.stock_location,0 from public.products
union all select id,'fridge'::public.stock_location,0 from public.products;

create function public.is_shop_member() returns boolean language sql stable security invoker set search_path='' as $$ select exists(select 1 from public.profiles p where p.id=(select auth.uid())) $$;
create function public.is_super_admin() returns boolean language sql stable security invoker set search_path='' as $$ select exists(select 1 from public.profiles p where p.id=(select auth.uid()) and p.role='super_admin') $$;

create function public.handle_new_shop_user() returns trigger language plpgsql security definer set search_path='' as $$
declare v_role public.shop_role;
begin
 if lower(new.email) not in ('sadmin@gmail.com','mgmt.retailhub@gmail.com') then raise exception 'This email is not approved for YASH BEER SHOP'; end if;
 v_role:=case when lower(new.email)='sadmin@gmail.com' then 'super_admin'::public.shop_role else 'management'::public.shop_role end;
 insert into public.profiles(id,email,role) values(new.id,lower(new.email),v_role) on conflict(id) do update set email=excluded.email;
 return new;
end $$;
create trigger on_auth_user_created_shop after insert on auth.users for each row execute function public.handle_new_shop_user();
revoke all on function public.handle_new_shop_user() from public,anon,authenticated;
grant execute on function public.handle_new_shop_user() to postgres;

create function public.initialize_opening_stock(p_rows jsonb,p_starting_date date) returns jsonb language plpgsql security invoker set search_path='' as $$
declare r jsonb; v_product uuid; vg integer; vf integer; v_count integer:=0;
begin
 if not public.is_super_admin() then raise exception 'Only Super Admin can initialize stock'; end if;
 perform 1 from public.system_setup where id=true for update;
 if (select initialized from public.system_setup where id=true) then raise exception 'Opening stock is already initialized'; end if;
 if jsonb_typeof(p_rows)<>'array' or jsonb_array_length(p_rows)<>(select count(*) from public.products where is_active) then raise exception 'Opening stock must include every active product'; end if;
 for r in select * from jsonb_array_elements(p_rows) loop
  v_product:=(r->>'product_id')::uuid; vg:=(r->>'godown_quantity')::integer; vf:=(r->>'fridge_quantity')::integer;
  if vg<0 or vf<0 or not exists(select 1 from public.products where id=v_product and is_active) then raise exception 'Invalid opening stock row'; end if;
  update public.inventory_balances set quantity=vg,updated_at=now() where product_id=v_product and location='godown';
  update public.inventory_balances set quantity=vf,updated_at=now() where product_id=v_product and location='fridge';
  if vg>0 then insert into public.stock_movements(product_id,to_location,quantity,movement_type,notes,actor_id) values(v_product,'godown',vg,'opening','Opening godown balance',(select auth.uid())); end if;
  if vf>0 then insert into public.stock_movements(product_id,to_location,quantity,movement_type,notes,actor_id) values(v_product,'fridge',vf,'opening','Opening fridge balance',(select auth.uid())); end if;
  v_count:=v_count+1;
 end loop;
 if (select count(distinct (x->>'product_id')::uuid) from jsonb_array_elements(p_rows) x)<>v_count then raise exception 'Duplicate product rows in opening stock'; end if;
 update public.system_setup set initialized=true,starting_date=p_starting_date,initialized_by=(select auth.uid()),initialized_at=now() where id=true;
 insert into public.audit_logs(actor_id,action,entity_type,details) values((select auth.uid()),'opening_stock_initialized','system_setup',jsonb_build_object('products',v_count,'starting_date',p_starting_date));
 return jsonb_build_object('initialized',true,'products',v_count);
end $$;

create function public.record_barcode_sale(p_barcode text,p_idempotency_key uuid) returns jsonb language plpgsql security invoker set search_path='' as $$
declare p public.products%rowtype; s public.sales%rowtype; q integer; v_sale uuid; v_amount numeric(12,2); v_cost numeric(12,2);
begin
 if not public.is_shop_member() then raise exception 'Not authorized'; end if;
 if not (select initialized from public.system_setup where id=true) then raise exception 'Opening stock setup is not complete'; end if;
 select * into s from public.sales where idempotency_key=p_idempotency_key;
 if found then return jsonb_build_object('duplicate',true,'amount',s.total_amount,'sale_id',s.id); end if;
 select * into p from public.products where barcode=regexp_replace(p_barcode,'\s','','g') and is_active;
 if not found then raise exception 'Unknown barcode'; end if;
 insert into public.sales(idempotency_key,total_amount,total_cost,actor_id) values(p_idempotency_key,0,0,(select auth.uid())) returning id into v_sale;
 update public.inventory_balances set quantity=quantity-1,updated_at=now() where product_id=p.id and location='fridge' and quantity>=1 returning quantity into q;
 if not found then raise exception 'No fridge stock available for %',p.name; end if;
 v_amount:=p.selling_price; v_cost:=p.purchase_cost;
 insert into public.sale_items(sale_id,product_id,quantity,selling_price_snapshot,purchase_cost_snapshot,line_total,line_cost) values(v_sale,p.id,1,v_amount,v_cost,v_amount,v_cost);
 update public.sales set total_amount=v_amount,total_cost=v_cost where id=v_sale;
 insert into public.stock_movements(product_id,from_location,quantity,movement_type,reference_id,actor_id) values(p.id,'fridge',1,'sale',v_sale,(select auth.uid()));
 return jsonb_build_object('duplicate',false,'sale_id',v_sale,'amount',v_amount,'cost',v_cost,'product',p.name);
end $$;

create function public.add_godown_stock(p_product_id uuid,p_quantity integer,p_unit_cost numeric,p_supplier text default null,p_invoice_reference text default null,p_purchase_date date default null,p_notes text default null) returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_purchase uuid;
begin
 if not public.is_super_admin() then raise exception 'Only Super Admin can add purchases'; end if;
 if p_quantity<=0 or p_unit_cost<0 then raise exception 'Invalid stock quantity or cost'; end if;
 update public.inventory_balances set quantity=quantity+p_quantity,updated_at=now() where product_id=p_product_id and location='godown';
 if not found then raise exception 'Product does not exist'; end if;
 insert into public.purchases(product_id,quantity,unit_cost,supplier,invoice_reference,purchase_date,notes,actor_id) values(p_product_id,p_quantity,p_unit_cost,p_supplier,p_invoice_reference,coalesce(p_purchase_date,(now() at time zone 'Asia/Kolkata')::date),p_notes,(select auth.uid())) returning id into v_purchase;
 insert into public.stock_movements(product_id,to_location,quantity,movement_type,reference_id,notes,actor_id) values(p_product_id,'godown',p_quantity,'purchase',v_purchase,p_notes,(select auth.uid()));
 return jsonb_build_object('purchase_id',v_purchase,'quantity',p_quantity);
end $$;

create function public.transfer_to_fridge(p_product_id uuid,p_quantity integer,p_notes text default null) returns jsonb language plpgsql security invoker set search_path='' as $$
begin
 if not public.is_shop_member() then raise exception 'Not authorized'; end if;
 if not (select initialized from public.system_setup where id=true) then raise exception 'Opening stock setup is not complete'; end if;
 if p_quantity<=0 then raise exception 'Quantity must be positive'; end if;
 perform 1 from public.inventory_balances where product_id=p_product_id order by location for update;
 update public.inventory_balances set quantity=quantity-p_quantity,updated_at=now() where product_id=p_product_id and location='godown' and quantity>=p_quantity;
 if not found then raise exception 'Not enough godown stock'; end if;
 update public.inventory_balances set quantity=quantity+p_quantity,updated_at=now() where product_id=p_product_id and location='fridge';
 insert into public.stock_movements(product_id,from_location,to_location,quantity,movement_type,notes,actor_id) values(p_product_id,'godown','fridge',p_quantity,'transfer',p_notes,(select auth.uid()));
 return jsonb_build_object('transferred',p_quantity);
end $$;

create function public.add_expense(p_amount numeric,p_category text,p_description text default null,p_expense_date date default null) returns uuid language plpgsql security invoker set search_path='' as $$
declare v_id uuid;
begin
 if not public.is_shop_member() or p_amount<=0 or p_category not in ('electricity','rent','transport','staff','other') then raise exception 'Invalid expense or permission'; end if;
 insert into public.expenses(amount,category,description,expense_date,actor_id) values(p_amount,p_category,p_description,coalesce(p_expense_date,(now() at time zone 'Asia/Kolkata')::date),(select auth.uid())) returning id into v_id;
 return v_id;
end $$;

create function public.log_scanner_diagnostic(p_event_type text,p_barcode text default null,p_product_id uuid default null,p_details jsonb default '{}'::jsonb) returns uuid language plpgsql security invoker set search_path='' as $$
declare v_id uuid;
begin
 if not public.is_shop_member() then raise exception 'Not authorized'; end if;
 insert into public.scanner_events(event_type,barcode,product_id,details,actor_id) values(p_event_type,left(p_barcode,64),p_product_id,coalesce(p_details,'{}'::jsonb),(select auth.uid())) returning id into v_id;
 return v_id;
end $$;

create function public.update_scanner_settings(p_enabled boolean,p_auto_sale boolean,p_sound_enabled boolean,p_auto_focus boolean,p_success_notifications boolean,p_input_mode text,p_prefix text,p_suffix text,p_completion_timeout_ms integer,p_min_length integer,p_max_length integer) returns void language plpgsql security invoker set search_path='' as $$
begin
 if not public.is_super_admin() then raise exception 'Only Super Admin can change scanner settings'; end if;
 update public.scanner_settings set enabled=p_enabled,auto_sale=p_auto_sale,sound_enabled=p_sound_enabled,auto_focus=p_auto_focus,input_mode=p_input_mode,prefix=p_prefix,suffix=p_suffix,completion_timeout_ms=p_completion_timeout_ms,min_length=p_min_length,max_length=p_max_length,updated_at=now(),updated_by=(select auth.uid()) where id=true;
 if not found then raise exception 'Scanner settings row missing'; end if;
end $$;

create function public.update_product_admin(p_product_id uuid,p_selling_price numeric,p_purchase_cost numeric,p_barcode text,p_fridge_low_stock integer,p_fridge_reorder_stock integer,p_godown_low_stock integer,p_godown_reorder_stock integer) returns void language plpgsql security invoker set search_path='' as $$
begin
 if not public.is_super_admin() then raise exception 'Only Super Admin can edit catalogue'; end if;
 if p_selling_price<0 or p_purchase_cost<0 or p_fridge_low_stock<0 or p_fridge_reorder_stock<0 or p_godown_low_stock<0 or p_godown_reorder_stock<0 then raise exception 'Values must be zero or higher'; end if;
 if length(regexp_replace(p_barcode,'\s','','g')) not between 8 and 64 then raise exception 'Barcode length is invalid'; end if;
 update public.products set selling_price=p_selling_price,purchase_cost=p_purchase_cost,barcode=regexp_replace(p_barcode,'\s','','g'),fridge_low_stock=p_fridge_low_stock,fridge_reorder_stock=p_fridge_reorder_stock,godown_low_stock=p_godown_low_stock,godown_reorder_stock=p_godown_reorder_stock,updated_at=now() where id=p_product_id;
 if not found then raise exception 'Product does not exist'; end if;
 insert into public.audit_logs(actor_id,action,entity_type,entity_id,details) values((select auth.uid()),'product_updated','product',p_product_id,jsonb_build_object('selling_price',p_selling_price,'purchase_cost',p_purchase_cost));
end $$;

create function public.get_business_report(p_start_date date,p_end_date date) returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare result jsonb;
begin
 if not public.is_shop_member() or p_end_date<p_start_date or p_end_date-p_start_date>3660 then raise exception 'Invalid report range'; end if;
 with daily as (
  select (s.created_at at time zone 'Asia/Kolkata')::date as sale_day,sum(s.total_amount) as day_sales,sum(s.total_cost) as day_cost,count(distinct s.id) as transactions,coalesce(sum(i.quantity),0) as units
  from public.sales s left join public.sale_items i on i.sale_id=s.id where (s.created_at at time zone 'Asia/Kolkata')::date between p_start_date and p_end_date group by 1
 ), prods as (
  select p.id,p.name,sum(i.quantity) units,sum(i.line_total) sales,sum(i.line_total-i.line_cost) profit
  from public.sale_items i join public.sales s on s.id=i.sale_id join public.products p on p.id=i.product_id where (s.created_at at time zone 'Asia/Kolkata')::date between p_start_date and p_end_date group by p.id,p.name
 ), hourly as (
  select extract(hour from s.created_at at time zone 'Asia/Kolkata')::integer as sale_hour,sum(s.total_amount) as hour_sales,coalesce(sum(i.quantity),0) as units
  from public.sales s left join public.sale_items i on i.sale_id=s.id where (s.created_at at time zone 'Asia/Kolkata')::date between p_start_date and p_end_date group by 1
 ), expense_total as (select coalesce(sum(amount),0) amount from public.expenses where expense_date between p_start_date and p_end_date)
 select jsonb_build_object('start_date',p_start_date,'end_date',p_end_date,'sales',coalesce((select sum(day_sales) from daily),0),'cost_of_goods_sold',coalesce((select sum(day_cost) from daily),0),'gross_profit',coalesce((select sum(day_sales-day_cost) from daily),0),'expenses',(select amount from expense_total),'transactions',coalesce((select sum(transactions) from daily),0),'units',coalesce((select sum(units) from daily),0),'daily',coalesce((select jsonb_agg(jsonb_build_object('date',sale_day,'sales',day_sales,'units',units,'transactions',transactions,'gross_profit',day_sales-day_cost) order by sale_day) from daily),'[]'::jsonb),'products',coalesce((select jsonb_agg(jsonb_build_object('product_id',id,'name',name,'units',units,'sales',sales,'profit',profit) order by sales desc) from prods),'[]'::jsonb),'hourly',coalesce((select jsonb_agg(jsonb_build_object('hour',sale_hour,'sales',hour_sales,'units',units) order by sale_hour) from hourly),'[]'::jsonb)) into result;
 return result;
end $$;

create function public.get_system_health() returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare v_size bigint;v_sales bigint;v_buckets bigint;v_objects bigint;v_storage bigint;
begin
 if not public.is_super_admin() then raise exception 'Only Super Admin can view system health'; end if;
 select pg_database_size(current_database()) into v_size;
 select count(*) into v_sales from public.sales;
 select count(*) into v_buckets from storage.buckets;
 select count(*),coalesce(sum((metadata->>'size')::bigint),0) into v_objects,v_storage from storage.objects;
 return jsonb_build_object('database_bytes',v_size,'database_limit_bytes',524288000,'sales',v_sales,'storage_buckets',v_buckets,'storage_objects',v_objects,'storage_bytes',v_storage);
end $$;

alter table public.profiles enable row level security;
alter table public.products enable row level security;
alter table public.inventory_balances enable row level security;
alter table public.stock_movements enable row level security;
alter table public.purchases enable row level security;
alter table public.sales enable row level security;
alter table public.sale_items enable row level security;
alter table public.expenses enable row level security;
alter table public.system_setup enable row level security;
alter table public.scanner_settings enable row level security;
alter table public.scanner_events enable row level security;
alter table public.audit_logs enable row level security;
create policy profiles_read_self_or_admin on public.profiles for select to authenticated using(id=(select auth.uid()) or public.is_super_admin());
create policy products_read_members on public.products for select to authenticated using(public.is_shop_member());
create policy balances_read_members on public.inventory_balances for select to authenticated using(public.is_shop_member());
create policy movements_read_admin on public.stock_movements for select to authenticated using(public.is_super_admin());
create policy purchases_read_admin on public.purchases for select to authenticated using(public.is_super_admin());
create policy sales_read_members on public.sales for select to authenticated using(public.is_shop_member());
create policy sale_items_read_members on public.sale_items for select to authenticated using(public.is_shop_member());
create policy expenses_read_members on public.expenses for select to authenticated using(public.is_shop_member());
create policy system_setup_read_members on public.system_setup for select to authenticated using(public.is_shop_member());
create policy scanner_settings_read_members on public.scanner_settings for select to authenticated using(public.is_shop_member());
create policy scanner_events_read_admin on public.scanner_events for select to authenticated using(public.is_super_admin());
create policy audit_logs_read_admin on public.audit_logs for select to authenticated using(public.is_super_admin());
grant usage on schema public to authenticated;
grant select on public.profiles,public.products,public.inventory_balances,public.stock_movements,public.purchases,public.sales,public.sale_items,public.expenses,public.system_setup,public.scanner_settings,public.scanner_events,public.audit_logs to authenticated;
grant execute on function public.is_shop_member(),public.is_super_admin(),public.initialize_opening_stock(jsonb,date),public.record_barcode_sale(text,uuid),public.add_godown_stock(uuid,integer,numeric,text,text,date,text),public.transfer_to_fridge(uuid,integer,text),public.add_expense(numeric,text,text,date),public.log_scanner_diagnostic(text,text,uuid,jsonb),public.update_scanner_settings(boolean,boolean,boolean,boolean,boolean,text,text,text,integer,integer,integer),public.update_product_admin(uuid,numeric,numeric,text,integer,integer,integer,integer),public.get_business_report(date,date),public.get_system_health() to authenticated;
alter publication supabase_realtime add table public.sales;
alter publication supabase_realtime add table public.inventory_balances;
alter publication supabase_realtime add table public.expenses;
