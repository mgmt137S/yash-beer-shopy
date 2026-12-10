alter table public.scanner_settings
  add column if not exists duplicate_prevention_enabled boolean not null default true,
  add column if not exists duplicate_window_ms integer not null default 350,
  add column if not exists min_scan_interval_ms integer not null default 0,
  add column if not exists processing_delay_ms integer not null default 0;

create or replace function private.update_scanner_settings_v2(
  p_enabled boolean,p_auto_sale boolean,p_sound_enabled boolean,p_auto_focus boolean,
  p_success_notifications boolean,p_input_mode text,p_prefix text,p_suffix text,
  p_completion_timeout_ms integer,p_min_length integer,p_max_length integer,
  p_duplicate_prevention_enabled boolean,p_duplicate_window_ms integer,
  p_min_scan_interval_ms integer,p_processing_delay_ms integer
) returns void language plpgsql security definer set search_path=''
as $$
begin
  if not exists(select 1 from public.profiles where id=(select auth.uid()) and role='super_admin') then raise exception 'Only Super Admin can change scanner settings'; end if;
  if p_duplicate_window_ms not between 0 and 10000 or p_min_scan_interval_ms not between 0 and 10000 or p_processing_delay_ms not between 0 and 5000 then raise exception 'Scanner timing settings are outside allowed limits'; end if;
  perform private.update_scanner_settings(p_enabled,p_auto_sale,p_sound_enabled,p_auto_focus,p_success_notifications,p_input_mode,p_prefix,p_suffix,p_completion_timeout_ms,p_min_length,p_max_length);
  update public.scanner_settings set duplicate_prevention_enabled=p_duplicate_prevention_enabled,duplicate_window_ms=p_duplicate_window_ms,min_scan_interval_ms=p_min_scan_interval_ms,processing_delay_ms=p_processing_delay_ms,updated_at=clock_timestamp(),updated_by=(select auth.uid()) where id=true;
end;
$$;

create or replace function public.update_scanner_settings(
  p_enabled boolean,p_auto_sale boolean,p_sound_enabled boolean,p_auto_focus boolean,
  p_success_notifications boolean,p_input_mode text,p_prefix text,p_suffix text,
  p_completion_timeout_ms integer,p_min_length integer,p_max_length integer,
  p_duplicate_prevention_enabled boolean,p_duplicate_window_ms integer,
  p_min_scan_interval_ms integer,p_processing_delay_ms integer
) returns void language plpgsql set search_path=''
as $$
begin
  if not exists(select 1 from public.profiles where id=(select auth.uid()) and role='super_admin') then raise exception 'Only Super Admin can change scanner settings'; end if;
  perform private.update_scanner_settings_v2(p_enabled,p_auto_sale,p_sound_enabled,p_auto_focus,p_success_notifications,p_input_mode,p_prefix,p_suffix,p_completion_timeout_ms,p_min_length,p_max_length,p_duplicate_prevention_enabled,p_duplicate_window_ms,p_min_scan_interval_ms,p_processing_delay_ms);
end;
$$;

create or replace function private.save_product_catalogue_admin_v4(
  p_product_id uuid,p_name text,p_barcode text,p_case_capacity integer,p_selling_price numeric,p_purchase_cost numeric,
  p_godown_low_stock integer,p_fridge_low_stock integer,p_image_url text,p_case_image_url text,p_barcode_is_placeholder boolean,
  p_initial_godown_quantity integer,p_initial_fridge_quantity integer
) returns jsonb language plpgsql security definer set search_path=''
as $$
declare v_result jsonb; v_product_id uuid; v_created boolean;
begin
  if p_initial_godown_quantity is null or p_initial_godown_quantity<0 or p_initial_fridge_quantity is null or p_initial_fridge_quantity<0 then raise exception 'Initial stock quantities must be non-negative'; end if;
  v_result:=private.save_product_catalogue_admin_v3(p_product_id,p_name,p_barcode,p_case_capacity,p_selling_price,p_purchase_cost,p_godown_low_stock,p_fridge_low_stock,p_image_url,p_case_image_url,p_barcode_is_placeholder);
  v_product_id:=(v_result->>'product_id')::uuid; v_created:=coalesce((v_result->>'created')::boolean,false);
  if v_created then
    update public.inventory_balances set quantity=case location when 'godown' then p_initial_godown_quantity when 'fridge' then p_initial_fridge_quantity else quantity end,updated_at=clock_timestamp() where product_id=v_product_id;
    if p_initial_godown_quantity>0 then insert into public.stock_movements(product_id,to_location,quantity,movement_type,notes,actor_id) values(v_product_id,'godown',p_initial_godown_quantity,'opening_stock','Initial Godown quantity at product creation',(select auth.uid())); end if;
    if p_initial_fridge_quantity>0 then insert into public.stock_movements(product_id,to_location,quantity,movement_type,notes,actor_id) values(v_product_id,'fridge',p_initial_fridge_quantity,'opening_stock','Initial Fridge quantity at product creation',(select auth.uid())); end if;
  end if;
  return v_result;
end;
$$;

create or replace function public.save_product_catalogue_admin_v4(
  p_product_id uuid,p_name text,p_barcode text,p_case_capacity integer,p_selling_price numeric,p_purchase_cost numeric,
  p_godown_low_stock integer,p_fridge_low_stock integer,p_image_url text,p_case_image_url text,p_barcode_is_placeholder boolean,
  p_initial_godown_quantity integer,p_initial_fridge_quantity integer
) returns jsonb language plpgsql set search_path=''
as $$
begin
  if not exists(select 1 from public.profiles where id=(select auth.uid()) and role='super_admin') then raise exception 'Only Super Admin can manage the product catalogue'; end if;
  return private.save_product_catalogue_admin_v4(p_product_id,p_name,p_barcode,p_case_capacity,p_selling_price,p_purchase_cost,p_godown_low_stock,p_fridge_low_stock,p_image_url,p_case_image_url,p_barcode_is_placeholder,p_initial_godown_quantity,p_initial_fridge_quantity);
end;
$$;

create or replace function public.set_product_active(p_product_id uuid,p_is_active boolean)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare v_name text;
begin
  if not exists(select 1 from public.profiles where id=(select auth.uid()) and role='super_admin') then raise exception 'Only Super Admin can discontinue or reactivate products'; end if;
  update public.products set is_active=p_is_active,updated_at=clock_timestamp() where id=p_product_id returning name into v_name;
  if not found then raise exception 'Product does not exist'; end if;
  insert into public.audit_logs(actor_id,action,entity_type,entity_id,details) values((select auth.uid()),case when p_is_active then 'product_reactivated' else 'product_discontinued' end,'product',p_product_id,jsonb_build_object('name',v_name,'is_active',p_is_active));
  return jsonb_build_object('product_id',p_product_id,'is_active',p_is_active,'name',v_name);
end;
$$;