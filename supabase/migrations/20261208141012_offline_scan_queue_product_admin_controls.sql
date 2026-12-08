-- Offline-first barcode sales, product catalogue management and per-product reminder controls.
-- Applied on the live YASH BEER SHOP database under migration
-- 20261208141012_offline_scan_queue_product_admin_controls.

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'Beer',
  ADD COLUMN IF NOT EXISTS low_stock_reminder_enabled boolean NOT NULL DEFAULT true;

CREATE OR REPLACE FUNCTION private.record_barcode_sale_at(
  p_barcode text,
  p_idempotency_key uuid,
  p_scanned_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  p public.products%rowtype;
  s public.sales%rowtype;
  q integer;
  v_sale uuid;
  v_amount numeric(12,2);
  v_cost numeric(12,2);
  v_scan_time timestamptz := COALESCE(p_scanned_at, clock_timestamp());
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = (SELECT auth.uid())) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;
  IF NOT (SELECT initialized FROM public.system_setup WHERE id = true) THEN
    RAISE EXCEPTION 'Opening stock setup is not complete';
  END IF;
  IF NOT (SELECT setup_complete FROM public.fridge_settings WHERE id = true) THEN
    RAISE EXCEPTION 'First-time fridge stock setup is not complete';
  END IF;
  IF p_idempotency_key IS NULL OR p_barcode IS NULL OR btrim(p_barcode) = '' THEN
    RAISE EXCEPTION 'Barcode and idempotency key are required';
  END IF;

  INSERT INTO public.sales(idempotency_key,total_amount,total_cost,actor_id,created_at)
  VALUES(p_idempotency_key,0,0,(SELECT auth.uid()),v_scan_time)
  ON CONFLICT(idempotency_key) DO NOTHING
  RETURNING id INTO v_sale;

  IF v_sale IS NULL THEN
    SELECT * INTO s FROM public.sales WHERE idempotency_key=p_idempotency_key;
    RETURN jsonb_build_object('duplicate',true,'amount',s.total_amount,'sale_id',s.id,'scanned_at',s.created_at);
  END IF;

  PERFORM private.snapshot_fridge_daily_opening();

  SELECT * INTO p
  FROM public.products
  WHERE barcode=regexp_replace(p_barcode,'\\s','','g') AND is_active;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown barcode';
  END IF;

  UPDATE public.inventory_balances
  SET quantity=quantity-1,updated_at=clock_timestamp()
  WHERE product_id=p.id AND location='fridge' AND quantity>=1
  RETURNING quantity INTO q;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'No fridge stock available for %',p.name;
  END IF;

  v_amount:=p.selling_price;
  v_cost:=p.purchase_cost;

  INSERT INTO public.sale_items(
    sale_id,product_id,quantity,selling_price_snapshot,purchase_cost_snapshot,line_total,line_cost
  )
  VALUES(v_sale,p.id,1,v_amount,v_cost,v_amount,v_cost);

  UPDATE public.sales SET total_amount=v_amount,total_cost=v_cost WHERE id=v_sale;

  INSERT INTO public.stock_movements(
    product_id,from_location,quantity,movement_type,reference_id,actor_id,created_at
  )
  VALUES(p.id,'fridge',1,'sale',v_sale,(SELECT auth.uid()),v_scan_time);

  RETURN jsonb_build_object(
    'duplicate',false,'sale_id',v_sale,'amount',v_amount,'cost',v_cost,
    'product',p.name,'scanned_at',v_scan_time
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_barcode_sale_at(
  p_barcode text,
  p_idempotency_key uuid,
  p_scanned_at timestamptz
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid())) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;
  RETURN private.record_barcode_sale_at(p_barcode,p_idempotency_key,p_scanned_at);
END;
$function$;

REVOKE ALL ON FUNCTION private.record_barcode_sale_at(text,uuid,timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.record_barcode_sale_at(text,uuid,timestamptz) TO authenticated;
REVOKE ALL ON FUNCTION public.record_barcode_sale_at(text,uuid,timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_barcode_sale_at(text,uuid,timestamptz) TO authenticated;

CREATE OR REPLACE FUNCTION private.save_product_catalogue_admin(
  p_product_id uuid,
  p_name text,
  p_brand text,
  p_barcode text,
  p_category text,
  p_size_ml integer,
  p_unit_label text,
  p_case_capacity integer,
  p_selling_price numeric,
  p_purchase_cost numeric,
  p_image_url text,
  p_godown_low_stock integer,
  p_godown_reorder_stock integer,
  p_fridge_low_stock integer,
  p_fridge_reorder_stock integer,
  p_low_stock_reminder_enabled boolean,
  p_is_active boolean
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

  IF NULLIF(btrim(p_name),'') IS NULL OR NULLIF(btrim(p_brand),'') IS NULL
     OR NULLIF(btrim(p_category),'') IS NULL OR NULLIF(btrim(p_unit_label),'') IS NULL THEN
    RAISE EXCEPTION 'Product name, brand, category and unit are required';
  END IF;
  IF p_barcode IS NULL OR p_barcode !~ '^[0-9]{8,64}$' THEN
    RAISE EXCEPTION 'Barcode must contain 8 to 64 digits';
  END IF;
  IF p_size_ml IS NULL OR p_size_ml <= 0 OR p_case_capacity IS NULL OR p_case_capacity <= 0 THEN
    RAISE EXCEPTION 'Product size and case capacity must be positive';
  END IF;
  IF p_selling_price IS NULL OR p_selling_price < 0
     OR p_purchase_cost IS NULL OR p_purchase_cost < 0
     OR p_godown_low_stock IS NULL OR p_godown_low_stock < 0
     OR p_godown_reorder_stock IS NULL OR p_godown_reorder_stock < 0
     OR p_fridge_low_stock IS NULL OR p_fridge_low_stock < 0
     OR p_fridge_reorder_stock IS NULL OR p_fridge_reorder_stock < 0
     OR p_low_stock_reminder_enabled IS NULL OR p_is_active IS NULL THEN
    RAISE EXCEPTION 'Prices, stock thresholds and status values are invalid';
  END IF;

  IF v_product_id IS NULL THEN
    INSERT INTO public.products(
      name,brand,size_ml,unit_label,selling_price,purchase_cost,barcode,case_capacity,
      fridge_low_stock,fridge_reorder_stock,godown_low_stock,godown_reorder_stock,
      image_url,is_active,category,low_stock_reminder_enabled
    )
    VALUES(
      btrim(p_name),btrim(p_brand),p_size_ml,btrim(p_unit_label),p_selling_price,p_purchase_cost,p_barcode,p_case_capacity,
      p_fridge_low_stock,p_fridge_reorder_stock,p_godown_low_stock,p_godown_reorder_stock,
      p_image_url,p_is_active,btrim(p_category),p_low_stock_reminder_enabled
    )
    RETURNING id INTO v_product_id;

    INSERT INTO public.inventory_balances(product_id,location,quantity)
    VALUES(v_product_id,'godown',0),(v_product_id,'fridge',0);
    v_created := true;
  ELSE
    UPDATE public.products
    SET name=btrim(p_name),brand=btrim(p_brand),size_ml=p_size_ml,unit_label=btrim(p_unit_label),
        selling_price=p_selling_price,purchase_cost=p_purchase_cost,barcode=p_barcode,
        case_capacity=p_case_capacity,fridge_low_stock=p_fridge_low_stock,
        fridge_reorder_stock=p_fridge_reorder_stock,godown_low_stock=p_godown_low_stock,
        godown_reorder_stock=p_godown_reorder_stock,image_url=p_image_url,
        category=btrim(p_category),low_stock_reminder_enabled=p_low_stock_reminder_enabled,
        is_active=p_is_active,updated_at=clock_timestamp()
    WHERE id=v_product_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Product does not exist'; END IF;
  END IF;

  INSERT INTO public.audit_logs(actor_id,action,entity_type,entity_id,details)
  VALUES(
    (SELECT auth.uid()),
    CASE WHEN v_created THEN 'product_created' ELSE 'product_catalogue_updated' END,
    'product',v_product_id,
    jsonb_build_object('name',btrim(p_name),'barcode',p_barcode,'active',p_is_active,'category',btrim(p_category))
  );

  RETURN jsonb_build_object('product_id',v_product_id,'created',v_created);
END;
$function$;

CREATE OR REPLACE FUNCTION public.save_product_catalogue_admin(
  p_product_id uuid,
  p_name text,
  p_brand text,
  p_barcode text,
  p_category text,
  p_size_ml integer,
  p_unit_label text,
  p_case_capacity integer,
  p_selling_price numeric,
  p_purchase_cost numeric,
  p_image_url text,
  p_godown_low_stock integer,
  p_godown_reorder_stock integer,
  p_fridge_low_stock integer,
  p_fridge_reorder_stock integer,
  p_low_stock_reminder_enabled boolean,
  p_is_active boolean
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
  RETURN private.save_product_catalogue_admin(
    p_product_id,p_name,p_brand,p_barcode,p_category,p_size_ml,p_unit_label,p_case_capacity,
    p_selling_price,p_purchase_cost,p_image_url,p_godown_low_stock,p_godown_reorder_stock,
    p_fridge_low_stock,p_fridge_reorder_stock,p_low_stock_reminder_enabled,p_is_active
  );
END;
$function$;

REVOKE ALL ON FUNCTION private.save_product_catalogue_admin(uuid,text,text,text,text,integer,text,integer,numeric,numeric,text,integer,integer,integer,integer,boolean,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.save_product_catalogue_admin(uuid,text,text,text,text,integer,text,integer,numeric,numeric,text,integer,integer,integer,integer,boolean,boolean) TO authenticated;
REVOKE ALL ON FUNCTION public.save_product_catalogue_admin(uuid,text,text,text,text,integer,text,integer,numeric,numeric,text,integer,integer,integer,integer,boolean,boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_product_catalogue_admin(uuid,text,text,text,text,integer,text,integer,numeric,numeric,text,integer,integer,integer,integer,boolean,boolean) TO authenticated;

INSERT INTO storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
VALUES('product-images','product-images',true,4194304,ARRAY['image/png','image/jpeg','image/webp'])
ON CONFLICT(id) DO UPDATE SET public=true,file_size_limit=4194304,allowed_mime_types=ARRAY['image/png','image/jpeg','image/webp'];

DROP POLICY IF EXISTS product_images_admin_insert ON storage.objects;
CREATE POLICY product_images_admin_insert ON storage.objects
FOR INSERT TO authenticated
WITH CHECK (
  bucket_id='product-images'
  AND EXISTS(SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid()) AND role='super_admin')
);

DROP POLICY IF EXISTS product_images_admin_select ON storage.objects;
CREATE POLICY product_images_admin_select ON storage.objects
FOR SELECT TO authenticated
USING (
  bucket_id='product-images'
  AND EXISTS(SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid()) AND role='super_admin')
);

DROP POLICY IF EXISTS product_images_admin_update ON storage.objects;
CREATE POLICY product_images_admin_update ON storage.objects
FOR UPDATE TO authenticated
USING (
  bucket_id='product-images'
  AND EXISTS(SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid()) AND role='super_admin')
)
WITH CHECK (
  bucket_id='product-images'
  AND EXISTS(SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid()) AND role='super_admin')
);

DROP POLICY IF EXISTS product_images_admin_delete ON storage.objects;
CREATE POLICY product_images_admin_delete ON storage.objects
FOR DELETE TO authenticated
USING (
  bucket_id='product-images'
  AND EXISTS(SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid()) AND role='super_admin')
);
