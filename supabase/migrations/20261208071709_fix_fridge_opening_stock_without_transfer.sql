CREATE OR REPLACE FUNCTION private.initialize_fridge_stock(p_rows jsonb, p_complimentary_stock integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  r jsonb;
  v_product uuid;
  v_quantity integer;
  v_count integer := 0;
  v_expected integer;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = (SELECT auth.uid()) AND role = 'super_admin'
  ) THEN
    RAISE EXCEPTION 'Only Super Admin can initialize fridge stock';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.system_setup
    WHERE id = true AND initialized = true
  ) THEN
    RAISE EXCEPTION 'Complete godown opening stock setup first';
  END IF;

  IF (SELECT setup_complete FROM public.fridge_settings WHERE id = true) THEN
    RAISE EXCEPTION 'Fridge setup is already complete';
  END IF;

  IF p_complimentary_stock IS NULL OR p_complimentary_stock < 0 THEN
    RAISE EXCEPTION 'Complimentary stock must be zero or higher';
  END IF;

  IF jsonb_typeof(p_rows) <> 'array' THEN
    RAISE EXCEPTION 'Fridge opening stock must include every active product';
  END IF;

  SELECT count(*) INTO v_expected
  FROM public.products WHERE is_active = true;

  IF jsonb_array_length(p_rows) <> v_expected THEN
    RAISE EXCEPTION 'Fridge opening stock must include every active product';
  END IF;

  PERFORM 1 FROM public.fridge_settings WHERE id = true FOR UPDATE;

  FOR r IN SELECT value FROM jsonb_array_elements(p_rows) AS item(value) LOOP
    v_product := (r->>'product_id')::uuid;
    v_quantity := (r->>'fridge_quantity')::integer;

    IF v_product IS NULL OR v_quantity IS NULL OR v_quantity < 0
       OR NOT EXISTS (
         SELECT 1 FROM public.products
         WHERE id = v_product AND is_active = true
       ) THEN
      RAISE EXCEPTION 'Invalid fridge opening-stock row';
    END IF;

    -- First-time setup records the stock physically present in the fridge.
    -- It must not consume godown inventory or masquerade as a transfer.
    UPDATE public.inventory_balances
    SET quantity = v_quantity, updated_at = clock_timestamp()
    WHERE product_id = v_product AND location = 'fridge';

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Fridge balance row is missing for product %', v_product;
    END IF;

    IF v_quantity > 0 THEN
      INSERT INTO public.stock_movements(
        product_id, to_location, quantity, movement_type, notes, actor_id, created_at
      )
      VALUES (
        v_product, 'fridge', v_quantity, 'opening',
        'First-time fridge opening stock', (SELECT auth.uid()), clock_timestamp()
      );
    END IF;

    v_count := v_count + 1;
  END LOOP;

  IF (
    SELECT count(DISTINCT (item.value->>'product_id')::uuid)
    FROM jsonb_array_elements(p_rows) AS item(value)
  ) <> v_count THEN
    RAISE EXCEPTION 'Duplicate product rows in fridge opening stock';
  END IF;

  UPDATE public.fridge_settings
  SET setup_complete = true,
      complimentary_stock = p_complimentary_stock,
      updated_at = clock_timestamp(),
      updated_by = (SELECT auth.uid())
  WHERE id = true;

  PERFORM private.snapshot_fridge_daily_opening();

  INSERT INTO public.audit_logs(actor_id, action, entity_type, details)
  VALUES (
    (SELECT auth.uid()),
    'fridge_stock_initialized',
    'fridge_settings',
    jsonb_build_object('products', v_count, 'complimentary_stock', p_complimentary_stock)
  );

  RETURN jsonb_build_object(
    'initialized', true,
    'products', v_count,
    'complimentary_stock', p_complimentary_stock
  );
END;
$function$;
