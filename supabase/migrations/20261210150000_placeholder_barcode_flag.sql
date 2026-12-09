ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS barcode_is_placeholder boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION private.save_product_catalogue_admin_v3(
  p_product_id uuid,
  p_name text,
  p_barcode text,
  p_case_capacity integer,
  p_selling_price numeric,
  p_purchase_cost numeric,
  p_godown_low_stock integer,
  p_fridge_low_stock integer,
  p_image_url text,
  p_case_image_url text,
  p_barcode_is_placeholder boolean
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
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid()) AND role='super_admin') THEN
    RAISE EXCEPTION 'Only Super Admin can manage the product catalogue';
  END IF;
  IF NULLIF(btrim(p_name),'') IS NULL THEN RAISE EXCEPTION 'Product name is required'; END IF;
  IF p_barcode IS NULL OR p_barcode !~ '^[0-9]{8,64}$' THEN RAISE EXCEPTION 'Barcode must contain 8 to 64 digits'; END IF;
  IF p_case_capacity IS NULL OR p_case_capacity<=0 THEN RAISE EXCEPTION 'Units per case must be positive'; END IF;
  IF p_selling_price IS NULL OR p_selling_price<0 OR p_purchase_cost IS NULL OR p_purchase_cost<0
     OR p_godown_low_stock IS NULL OR p_godown_low_stock<0 OR p_fridge_low_stock IS NULL OR p_fridge_low_stock<0 THEN
    RAISE EXCEPTION 'Prices and stock thresholds must be zero or higher';
  END IF;
  IF p_barcode_is_placeholder IS DISTINCT FROM (p_barcode IN ('1111111111','0000000000','2222222222','2222222232','3333333333')) THEN
    RAISE EXCEPTION 'Placeholder barcode flag must match the approved placeholder list';
  END IF;

  IF v_product_id IS NULL THEN
    INSERT INTO public.products(
      name,brand,size_ml,unit_label,selling_price,purchase_cost,barcode,barcode_is_placeholder,case_capacity,
      fridge_low_stock,fridge_reorder_stock,godown_low_stock,godown_reorder_stock,
      image_url,case_image_url,is_active,category,low_stock_reminder_enabled,fridge_reminder_enabled
    ) VALUES (
      btrim(p_name),btrim(p_name),650,'bottle',p_selling_price,p_purchase_cost,p_barcode,p_barcode_is_placeholder,p_case_capacity,
      p_fridge_low_stock,floor(p_fridge_low_stock::numeric/2)::integer,
      p_godown_low_stock,floor(p_godown_low_stock::numeric/2)::integer,
      p_image_url,p_case_image_url,true,'Beer',p_godown_low_stock>0,p_fridge_low_stock>0
    ) RETURNING id INTO v_product_id;
    INSERT INTO public.inventory_balances(product_id,location,quantity)
    VALUES(v_product_id,'godown',0),(v_product_id,'fridge',0);
    v_created := true;
  ELSE
    UPDATE public.products SET
      name=btrim(p_name),selling_price=p_selling_price,purchase_cost=p_purchase_cost,barcode=p_barcode,
      barcode_is_placeholder=p_barcode_is_placeholder,case_capacity=p_case_capacity,
      fridge_low_stock=p_fridge_low_stock,fridge_reorder_stock=floor(p_fridge_low_stock::numeric/2)::integer,
      godown_low_stock=p_godown_low_stock,godown_reorder_stock=floor(p_godown_low_stock::numeric/2)::integer,
      image_url=COALESCE(p_image_url,image_url),case_image_url=COALESCE(p_case_image_url,case_image_url),
      low_stock_reminder_enabled=(p_godown_low_stock>0),fridge_reminder_enabled=(p_fridge_low_stock>0),
      updated_at=clock_timestamp()
    WHERE id=v_product_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Product does not exist'; END IF;
  END IF;

  INSERT INTO public.audit_logs(actor_id,action,entity_type,entity_id,details)
  VALUES((SELECT auth.uid()),CASE WHEN v_created THEN 'product_created' ELSE 'product_catalogue_updated' END,
    'product',v_product_id,jsonb_build_object('name',btrim(p_name),'barcode',p_barcode,
    'barcode_is_placeholder',p_barcode_is_placeholder,'case_capacity',p_case_capacity,
    'godown_low_stock',p_godown_low_stock,'fridge_low_stock',p_fridge_low_stock));
  RETURN jsonb_build_object('product_id',v_product_id,'created',v_created);
END;
$function$;

CREATE OR REPLACE FUNCTION public.save_product_catalogue_admin_v3(
  p_product_id uuid,p_name text,p_barcode text,p_case_capacity integer,p_selling_price numeric,
  p_purchase_cost numeric,p_godown_low_stock integer,p_fridge_low_stock integer,
  p_image_url text,p_case_image_url text,p_barcode_is_placeholder boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid()) AND role='super_admin') THEN
    RAISE EXCEPTION 'Only Super Admin can manage the product catalogue';
  END IF;
  RETURN private.save_product_catalogue_admin_v3(p_product_id,p_name,p_barcode,p_case_capacity,
    p_selling_price,p_purchase_cost,p_godown_low_stock,p_fridge_low_stock,p_image_url,p_case_image_url,
    p_barcode_is_placeholder);
END;
$function$;

REVOKE ALL ON FUNCTION private.save_product_catalogue_admin_v3(uuid,text,text,integer,numeric,numeric,integer,integer,text,text,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.save_product_catalogue_admin_v3(uuid,text,text,integer,numeric,numeric,integer,integer,text,text,boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.save_product_catalogue_admin_v3(uuid,text,text,integer,numeric,numeric,integer,integer,text,text,boolean) TO authenticated;
