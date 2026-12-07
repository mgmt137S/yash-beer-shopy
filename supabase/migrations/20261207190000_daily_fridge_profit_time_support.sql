
-- YASH BEER SHOP: trusted clock, fridge daily ledger and profit baseline.
-- Business timezone: Asia/Kolkata. Timestamps remain timestamptz/UTC.

ALTER TABLE public.sales
  ALTER COLUMN created_at SET DEFAULT clock_timestamp();
ALTER TABLE public.stock_movements
  ALTER COLUMN created_at SET DEFAULT clock_timestamp();

CREATE TABLE IF NOT EXISTS public.fridge_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  setup_complete boolean NOT NULL DEFAULT false,
  complimentary_stock integer NOT NULL DEFAULT 0 CHECK (complimentary_stock >= 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL
);

INSERT INTO public.fridge_settings(id, setup_complete, complimentary_stock)
VALUES (true, false, 0)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.fridge_daily_openings (
  business_date date PRIMARY KEY,
  opening_stock integer NOT NULL CHECK (opening_stock >= 0),
  complimentary_stock integer NOT NULL CHECK (complimentary_stock >= 0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS public.profit_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  baseline_amount numeric(14,2) NOT NULL DEFAULT 0 CHECK (baseline_amount >= 0),
  effective_from timestamptz NOT NULL DEFAULT '1970-01-01 00:00:00+00'::timestamptz,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL
);

INSERT INTO public.profit_settings(id, baseline_amount, effective_from)
VALUES (true, 0, '1970-01-01 00:00:00+00'::timestamptz)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.fridge_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fridge_daily_openings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profit_settings ENABLE ROW LEVEL SECURITY;

CREATE POLICY fridge_settings_read_members
  ON public.fridge_settings FOR SELECT TO authenticated
  USING (public.is_shop_member());

CREATE POLICY fridge_daily_openings_read_members
  ON public.fridge_daily_openings FOR SELECT TO authenticated
  USING (public.is_shop_member());

CREATE POLICY profit_settings_read_members
  ON public.profit_settings FOR SELECT TO authenticated
  USING (public.is_shop_member());

GRANT SELECT ON public.fridge_settings, public.fridge_daily_openings, public.profit_settings TO authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.fridge_settings, public.fridge_daily_openings, public.profit_settings FROM anon, authenticated;

-- Runs at midnight Asia/Kolkata, also called before first stock movement / summary request.
CREATE OR REPLACE FUNCTION private.snapshot_fridge_daily_opening()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_business_date date := (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.fridge_settings
    WHERE id = true AND setup_complete = true
  ) THEN
    RETURN;
  END IF;

  INSERT INTO public.fridge_daily_openings(
    business_date, opening_stock, complimentary_stock, created_by
  )
  SELECT
    v_business_date,
    COALESCE(SUM(b.quantity) FILTER (WHERE b.location = 'fridge'), 0)::integer,
    s.complimentary_stock,
    auth.uid()
  FROM public.fridge_settings s
  LEFT JOIN public.inventory_balances b ON b.location = 'fridge'
  WHERE s.id = true
  GROUP BY s.complimentary_stock
  ON CONFLICT (business_date) DO NOTHING;
END;
$function$;

CREATE OR REPLACE FUNCTION private.initialize_fridge_stock(
  p_rows jsonb,
  p_complimentary_stock integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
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

    IF v_quantity > 0 THEN
      UPDATE public.inventory_balances
      SET quantity = quantity - v_quantity, updated_at = clock_timestamp()
      WHERE product_id = v_product
        AND location = 'godown'
        AND quantity >= v_quantity;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Insufficient godown stock for product %', v_product;
      END IF;

      UPDATE public.inventory_balances
      SET quantity = quantity + v_quantity, updated_at = clock_timestamp()
      WHERE product_id = v_product AND location = 'fridge';

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Fridge balance row is missing for product %', v_product;
      END IF;

      INSERT INTO public.stock_movements(
        product_id, from_location, to_location, quantity,
        movement_type, notes, actor_id, created_at
      )
      VALUES (
        v_product, 'godown', 'fridge', v_quantity,
        'transfer', 'First-time fridge opening-stock setup',
        (SELECT auth.uid()), clock_timestamp()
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

CREATE OR REPLACE FUNCTION private.set_complimentary_stock(p_quantity integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = (SELECT auth.uid()) AND role = 'super_admin'
  ) THEN
    RAISE EXCEPTION 'Only Super Admin can change complimentary stock';
  END IF;

  IF p_quantity IS NULL OR p_quantity < 0 THEN
    RAISE EXCEPTION 'Complimentary stock must be zero or higher';
  END IF;

  IF NOT (SELECT setup_complete FROM public.fridge_settings WHERE id = true) THEN
    RAISE EXCEPTION 'Complete first-time fridge setup first';
  END IF;

  PERFORM private.snapshot_fridge_daily_opening();

  UPDATE public.fridge_settings
  SET complimentary_stock = p_quantity,
      updated_at = clock_timestamp(),
      updated_by = (SELECT auth.uid())
  WHERE id = true;

  INSERT INTO public.audit_logs(actor_id, action, entity_type, details)
  VALUES (
    (SELECT auth.uid()),
    'complimentary_stock_set',
    'fridge_settings',
    jsonb_build_object('complimentary_stock', p_quantity)
  );

  RETURN jsonb_build_object('complimentary_stock', p_quantity);
END;
$function$;

CREATE OR REPLACE FUNCTION private.set_total_profit_baseline(p_amount numeric)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_effective_from timestamptz := clock_timestamp();
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = (SELECT auth.uid()) AND role = 'super_admin'
  ) THEN
    RAISE EXCEPTION 'Only Super Admin can adjust total profit';
  END IF;

  IF p_amount IS NULL OR p_amount < 0 OR p_amount > 999999999999.99 THEN
    RAISE EXCEPTION 'Enter a valid non-negative profit amount';
  END IF;

  UPDATE public.profit_settings
  SET baseline_amount = round(p_amount, 2),
      effective_from = v_effective_from,
      updated_at = v_effective_from,
      updated_by = (SELECT auth.uid())
  WHERE id = true;

  INSERT INTO public.audit_logs(actor_id, action, entity_type, details)
  VALUES (
    (SELECT auth.uid()),
    'total_profit_baseline_set',
    'profit_settings',
    jsonb_build_object('baseline_amount', round(p_amount,2), 'effective_from', v_effective_from)
  );

  RETURN jsonb_build_object(
    'baseline_amount', round(p_amount,2),
    'effective_from', v_effective_from
  );
END;
$function$;

CREATE OR REPLACE FUNCTION private.get_total_profit()
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_total numeric(14,2);
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = (SELECT auth.uid())
  ) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  SELECT
    ps.baseline_amount
    + COALESCE(SUM(s.total_amount - s.total_cost), 0)
  INTO v_total
  FROM public.profit_settings ps
  LEFT JOIN public.sales s ON s.created_at > ps.effective_from
  WHERE ps.id = true
  GROUP BY ps.baseline_amount;

  RETURN COALESCE(v_total, 0);
END;
$function$;

CREATE OR REPLACE FUNCTION private.get_fridge_stock_summary()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_date date := (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date;
  v_settings public.fridge_settings%rowtype;
  v_opening public.fridge_daily_openings%rowtype;
  v_current_stock integer := 0;
  v_transfer_today boolean := false;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = (SELECT auth.uid())
  ) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  PERFORM private.snapshot_fridge_daily_opening();

  SELECT * INTO v_settings
  FROM public.fridge_settings WHERE id = true;

  SELECT COALESCE(SUM(quantity),0)::integer INTO v_current_stock
  FROM public.inventory_balances WHERE location = 'fridge';

  SELECT * INTO v_opening
  FROM public.fridge_daily_openings
  WHERE business_date = v_date;

  SELECT EXISTS (
    SELECT 1
    FROM public.stock_movements
    WHERE movement_type = 'transfer'
      AND to_location = 'fridge'
      AND (created_at AT TIME ZONE 'Asia/Kolkata')::date = v_date
  ) INTO v_transfer_today;

  RETURN jsonb_build_object(
    'setup_complete', COALESCE(v_settings.setup_complete,false),
    'business_date', v_date,
    'opening_stock_today', COALESCE(v_opening.opening_stock,0),
    'current_fridge_stock', v_current_stock,
    'complimentary_stock', COALESCE(v_settings.complimentary_stock,0),
    'fridge_transfer_today', v_transfer_today
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_fridge_stock_summary()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  RETURN private.get_fridge_stock_summary();
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_total_profit()
RETURNS numeric
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT private.get_total_profit();
$function$;

CREATE OR REPLACE FUNCTION public.get_server_time()
RETURNS timestamptz
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $function$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = (SELECT auth.uid())
  ) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;
  RETURN clock_timestamp();
END;
$function$;

CREATE OR REPLACE FUNCTION public.initialize_fridge_stock(
  p_rows jsonb,
  p_complimentary_stock integer
)
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT private.initialize_fridge_stock(p_rows, p_complimentary_stock);
$function$;

CREATE OR REPLACE FUNCTION public.set_complimentary_stock(p_quantity integer)
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT private.set_complimentary_stock(p_quantity);
$function$;

CREATE OR REPLACE FUNCTION public.set_total_profit_baseline(p_amount numeric)
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT private.set_total_profit_baseline(p_amount);
$function$;

CREATE OR REPLACE FUNCTION private.record_barcode_sale(
  p_barcode text,
  p_idempotency_key uuid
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
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = (SELECT auth.uid())
  ) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  IF NOT (SELECT initialized FROM public.system_setup WHERE id = true) THEN
    RAISE EXCEPTION 'Opening stock setup is not complete';
  END IF;

  IF NOT (SELECT setup_complete FROM public.fridge_settings WHERE id = true) THEN
    RAISE EXCEPTION 'First-time fridge stock setup is not complete';
  END IF;

  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'Idempotency key is required';
  END IF;

  INSERT INTO public.sales(idempotency_key,total_amount,total_cost,actor_id,created_at)
  VALUES(p_idempotency_key,0,0,(SELECT auth.uid()),clock_timestamp())
  ON CONFLICT(idempotency_key) DO NOTHING
  RETURNING id INTO v_sale;

  IF v_sale IS NULL THEN
    SELECT * INTO s FROM public.sales WHERE idempotency_key=p_idempotency_key;
    RETURN jsonb_build_object('duplicate',true,'amount',s.total_amount,'sale_id',s.id);
  END IF;

  PERFORM private.snapshot_fridge_daily_opening();

  SELECT * INTO p
  FROM public.products
  WHERE barcode=regexp_replace(p_barcode,'\s','','g') AND is_active;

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

  UPDATE public.sales
  SET total_amount=v_amount,total_cost=v_cost
  WHERE id=v_sale;

  INSERT INTO public.stock_movements(
    product_id,from_location,quantity,movement_type,reference_id,actor_id,created_at
  )
  VALUES(p.id,'fridge',1,'sale',v_sale,(SELECT auth.uid()),clock_timestamp());

  RETURN jsonb_build_object(
    'duplicate',false,'sale_id',v_sale,'amount',v_amount,'cost',v_cost,'product',p.name
  );
END;
$function$;

CREATE OR REPLACE FUNCTION private.transfer_to_fridge(
  p_product_id uuid,
  p_quantity integer,
  p_notes text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = (SELECT auth.uid())
  ) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  IF NOT (SELECT initialized FROM public.system_setup WHERE id = true) THEN
    RAISE EXCEPTION 'Opening stock setup is not complete';
  END IF;

  IF NOT (SELECT setup_complete FROM public.fridge_settings WHERE id = true) THEN
    RAISE EXCEPTION 'First-time fridge stock setup is not complete';
  END IF;

  IF p_quantity <= 0 THEN
    RAISE EXCEPTION 'Quantity must be positive';
  END IF;

  PERFORM private.snapshot_fridge_daily_opening();

  PERFORM 1
  FROM public.inventory_balances
  WHERE product_id=p_product_id
  ORDER BY location
  FOR UPDATE;

  UPDATE public.inventory_balances
  SET quantity=quantity-p_quantity,updated_at=clock_timestamp()
  WHERE product_id=p_product_id AND location='godown' AND quantity>=p_quantity;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Not enough godown stock';
  END IF;

  UPDATE public.inventory_balances
  SET quantity=quantity+p_quantity,updated_at=clock_timestamp()
  WHERE product_id=p_product_id AND location='fridge';

  INSERT INTO public.stock_movements(
    product_id,from_location,to_location,quantity,movement_type,notes,actor_id,created_at
  )
  VALUES(
    p_product_id,'godown','fridge',p_quantity,'transfer',p_notes,
    (SELECT auth.uid()),clock_timestamp()
  );

  RETURN jsonb_build_object('transferred',p_quantity);
END;
$function$;

-- Keep internal functions callable only to authenticated users where wrappers need them.
REVOKE ALL ON FUNCTION private.snapshot_fridge_daily_opening() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.initialize_fridge_stock(jsonb,integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.set_complimentary_stock(integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.set_total_profit_baseline(numeric) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION private.get_total_profit() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.get_fridge_stock_summary() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.initialize_fridge_stock(jsonb,integer) TO authenticated;
GRANT EXECUTE ON FUNCTION private.set_complimentary_stock(integer) TO authenticated;
GRANT EXECUTE ON FUNCTION private.set_total_profit_baseline(numeric) TO authenticated;

REVOKE ALL ON FUNCTION public.get_fridge_stock_summary() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_total_profit() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_server_time() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.initialize_fridge_stock(jsonb,integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_complimentary_stock(integer) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.set_total_profit_baseline(numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_fridge_stock_summary() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_total_profit() TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_server_time() TO authenticated;
GRANT EXECUTE ON FUNCTION public.initialize_fridge_stock(jsonb,integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_complimentary_stock(integer) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_total_profit_baseline(numeric) TO authenticated;

-- Supabase Cron runs on UTC; 18:30 UTC is 00:00 Asia/Kolkata.
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
GRANT USAGE ON SCHEMA cron TO postgres;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA cron TO postgres;

DO $cron$
DECLARE
  j record;
BEGIN
  FOR j IN SELECT jobid FROM cron.job WHERE jobname='yash-fridge-daily-opening-ist' LOOP
    PERFORM cron.unschedule(j.jobid);
  END LOOP;
  PERFORM cron.schedule(
    'yash-fridge-daily-opening-ist',
    '30 18 * * *',
    'SELECT private.snapshot_fridge_daily_opening();'
  );
END;
$cron$;
