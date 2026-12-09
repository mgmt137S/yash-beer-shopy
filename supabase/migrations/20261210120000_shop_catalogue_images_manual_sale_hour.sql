ALTER TABLE public.products ADD COLUMN IF NOT EXISTS case_image_url text;

CREATE OR REPLACE FUNCTION private.save_product_catalogue_admin_v2(
  p_product_id uuid,
  p_name text,
  p_barcode text,
  p_case_capacity integer,
  p_selling_price numeric,
  p_purchase_cost numeric,
  p_godown_low_stock integer,
  p_fridge_low_stock integer,
  p_image_url text,
  p_case_image_url text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_product_id uuid := p_product_id;
  v_created boolean := false;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id=(SELECT auth.uid()) AND role='super_admin'
  ) THEN
    RAISE EXCEPTION 'Only Super Admin can manage the product catalogue';
  END IF;

  IF NULLIF(btrim(p_name),'') IS NULL THEN
    RAISE EXCEPTION 'Product name is required';
  END IF;
  IF p_barcode IS NULL OR p_barcode !~ '^[0-9]{8,64}$' THEN
    RAISE EXCEPTION 'Barcode must contain 8 to 64 digits';
  END IF;
  IF p_case_capacity IS NULL OR p_case_capacity <= 0 THEN
    RAISE EXCEPTION 'Units per case must be positive';
  END IF;
  IF p_selling_price IS NULL OR p_selling_price < 0
     OR p_purchase_cost IS NULL OR p_purchase_cost < 0
     OR p_godown_low_stock IS NULL OR p_godown_low_stock < 0
     OR p_fridge_low_stock IS NULL OR p_fridge_low_stock < 0 THEN
    RAISE EXCEPTION 'Prices and stock thresholds must be zero or higher';
  END IF;

  IF v_product_id IS NULL THEN
    INSERT INTO public.products(
      name,brand,size_ml,unit_label,selling_price,purchase_cost,barcode,case_capacity,
      fridge_low_stock,fridge_reorder_stock,godown_low_stock,godown_reorder_stock,
      image_url,case_image_url,is_active,category,low_stock_reminder_enabled,fridge_reminder_enabled
    )
    VALUES(
      btrim(p_name),btrim(p_name),650,'bottle',p_selling_price,p_purchase_cost,p_barcode,p_case_capacity,
      p_fridge_low_stock, floor(p_fridge_low_stock::numeric/2)::integer,
      p_godown_low_stock, floor(p_godown_low_stock::numeric/2)::integer,
      p_image_url,p_case_image_url,true,'Beer',true,true
    )
    RETURNING id INTO v_product_id;

    INSERT INTO public.inventory_balances(product_id,location,quantity)
    VALUES(v_product_id,'godown',0),(v_product_id,'fridge',0);
    v_created := true;
  ELSE
    UPDATE public.products
    SET name=btrim(p_name),
        selling_price=p_selling_price,
        purchase_cost=p_purchase_cost,
        barcode=p_barcode,
        case_capacity=p_case_capacity,
        fridge_low_stock=p_fridge_low_stock,
        fridge_reorder_stock=floor(p_fridge_low_stock::numeric/2)::integer,
        godown_low_stock=p_godown_low_stock,
        godown_reorder_stock=floor(p_godown_low_stock::numeric/2)::integer,
        image_url=COALESCE(p_image_url,image_url),
        case_image_url=COALESCE(p_case_image_url,case_image_url),
        updated_at=clock_timestamp()
    WHERE id=v_product_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Product does not exist'; END IF;
  END IF;

  INSERT INTO public.audit_logs(actor_id,action,entity_type,entity_id,details)
  VALUES(
    (SELECT auth.uid()),
    CASE WHEN v_created THEN 'product_created' ELSE 'product_catalogue_updated' END,
    'product',v_product_id,
    jsonb_build_object('name',btrim(p_name),'barcode',p_barcode,'case_capacity',p_case_capacity,
      'godown_low_stock',p_godown_low_stock,'fridge_low_stock',p_fridge_low_stock)
  );

  RETURN jsonb_build_object('product_id',v_product_id,'created',v_created);
END;
$function$;

CREATE OR REPLACE FUNCTION public.save_product_catalogue_admin_v2(
  p_product_id uuid,
  p_name text,
  p_barcode text,
  p_case_capacity integer,
  p_selling_price numeric,
  p_purchase_cost numeric,
  p_godown_low_stock integer,
  p_fridge_low_stock integer,
  p_image_url text,
  p_case_image_url text
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id=(SELECT auth.uid()) AND role='super_admin'
  ) THEN
    RAISE EXCEPTION 'Only Super Admin can manage the product catalogue';
  END IF;
  RETURN private.save_product_catalogue_admin_v2(
    p_product_id,p_name,p_barcode,p_case_capacity,p_selling_price,p_purchase_cost,
    p_godown_low_stock,p_fridge_low_stock,p_image_url,p_case_image_url
  );
END;
$function$;

CREATE OR REPLACE FUNCTION private.record_manual_sale_at_hour(
  p_product_id uuid,
  p_quantity integer,
  p_sold_at timestamptz,
  p_idempotency_key uuid,
  p_data_epoch uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  p public.products%rowtype;
  s public.sales%rowtype;
  v_sale uuid;
  v_total numeric(14,2);
  v_cost numeric(14,2);
  v_epoch uuid;
  v_current_hour timestamp;
  v_selected_hour timestamp;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid()) AND role='super_admin') THEN
    RAISE EXCEPTION 'Only Super Admin can record manual sales';
  END IF;
  IF p_quantity IS NULL OR p_quantity<=0 OR p_quantity>100000
     OR p_sold_at IS NULL OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'Enter a valid quantity, hour and unique transaction ID';
  END IF;

  v_current_hour := date_trunc('hour',clock_timestamp() AT TIME ZONE 'Asia/Kolkata');
  v_selected_hour := p_sold_at AT TIME ZONE 'Asia/Kolkata';
  IF v_selected_hour<>date_trunc('hour',v_selected_hour)
     OR v_selected_hour<v_current_hour-interval '3 hours'
     OR v_selected_hour>v_current_hour THEN
    RAISE EXCEPTION 'Choose the current hour or one of the previous 3 hours';
  END IF;

  SELECT data_epoch INTO v_epoch FROM public.system_setup WHERE id=true FOR SHARE;
  IF p_data_epoch IS NULL OR p_data_epoch IS DISTINCT FROM v_epoch THEN
    RAISE EXCEPTION 'Business period has changed; reload the app before recording this sale';
  END IF;
  IF NOT (SELECT initialized FROM public.system_setup WHERE id=true)
     OR NOT (SELECT setup_complete FROM public.fridge_settings WHERE id=true) THEN
    RAISE EXCEPTION 'Opening stock setup is not complete';
  END IF;

  INSERT INTO public.sales(idempotency_key,total_amount,total_cost,actor_id,created_at,status,source)
  VALUES(p_idempotency_key,0,0,(SELECT auth.uid()),p_sold_at,'completed','manual')
  ON CONFLICT(idempotency_key) DO NOTHING
  RETURNING id INTO v_sale;
  IF v_sale IS NULL THEN
    SELECT * INTO s FROM public.sales WHERE idempotency_key=p_idempotency_key;
    RETURN jsonb_build_object('duplicate',true,'sale_id',s.id,'amount',s.total_amount,'status',s.status);
  END IF;

  SELECT * INTO p FROM public.products WHERE id=p_product_id AND is_active=true;
  IF NOT FOUND THEN RAISE EXCEPTION 'Select an active beer'; END IF;

  UPDATE public.inventory_balances SET quantity=quantity-p_quantity,updated_at=clock_timestamp()
  WHERE product_id=p.id AND location='fridge' AND quantity>=p_quantity;
  IF NOT FOUND THEN RAISE EXCEPTION 'Insufficient Fridge stock for %',p.name; END IF;

  PERFORM private.snapshot_fridge_daily_opening();
  v_total:=round(p.selling_price*p_quantity,2);
  v_cost:=round(p.purchase_cost*p_quantity,2);
  INSERT INTO public.sale_items(sale_id,product_id,quantity,selling_price_snapshot,purchase_cost_snapshot,line_total,line_cost)
  VALUES(v_sale,p.id,p_quantity,p.selling_price,p.purchase_cost,v_total,v_cost);
  UPDATE public.sales SET total_amount=v_total,total_cost=v_cost WHERE id=v_sale;
  INSERT INTO public.stock_movements(product_id,from_location,quantity,movement_type,reference_id,notes,actor_id,created_at)
  VALUES(p.id,'fridge',p_quantity,'sale',v_sale,'Manual sale · selected hour',(SELECT auth.uid()),p_sold_at);
  INSERT INTO private.profit_ledger(event_key,event_type,sale_id,amount,note,actor_id)
  VALUES('sale-profit:'||v_sale::text,'sale_profit',v_sale,round(v_total-v_cost,2),'Manual sale profit',(SELECT auth.uid()))
  ON CONFLICT DO NOTHING;

  RETURN jsonb_build_object('duplicate',false,'sale_id',v_sale,'amount',v_total,'cost',v_cost,
    'product',p.name,'status','completed','source','manual','sold_at',p_sold_at);
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_manual_sale_at_hour(
  p_product_id uuid,
  p_quantity integer,
  p_sold_at timestamptz,
  p_idempotency_key uuid,
  p_data_epoch uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid()) AND role='super_admin') THEN
    RAISE EXCEPTION 'Only Super Admin can record manual sales';
  END IF;
  RETURN private.record_manual_sale_at_hour(p_product_id,p_quantity,p_sold_at,p_idempotency_key,p_data_epoch);
END;
$function$;

GRANT EXECUTE ON FUNCTION private.save_product_catalogue_admin_v2(uuid,text,text,integer,numeric,numeric,integer,integer,text,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_product_catalogue_admin_v2(uuid,text,text,integer,numeric,numeric,integer,integer,text,text) TO authenticated;
GRANT EXECUTE ON FUNCTION private.record_manual_sale_at_hour(uuid,integer,timestamptz,uuid,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_manual_sale_at_hour(uuid,integer,timestamptz,uuid,uuid) TO authenticated;
REVOKE ALL ON FUNCTION private.save_product_catalogue_admin_v2(uuid,text,text,integer,numeric,numeric,integer,integer,text,text) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.save_product_catalogue_admin_v2(uuid,text,text,integer,numeric,numeric,integer,integer,text,text) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION private.record_manual_sale_at_hour(uuid,integer,timestamptz,uuid,uuid) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.record_manual_sale_at_hour(uuid,integer,timestamptz,uuid,uuid) FROM PUBLIC,anon;