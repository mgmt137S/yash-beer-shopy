-- Coordinated sales, profit, cancellation, reminder and data-epoch upgrade.
-- Apply only after reviewing the matching frontend commit. This is additive and does
-- not reset operational data. The reset routine is protected and is never run here.

ALTER TABLE public.system_setup
  ADD COLUMN IF NOT EXISTS data_epoch uuid NOT NULL DEFAULT gen_random_uuid();

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS fridge_reminder_enabled boolean NOT NULL DEFAULT true;

ALTER TABLE public.sales
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'completed',
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'scanner',
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancelled_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cancellation_reason text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='public.sales'::regclass AND conname='sales_status_check'
  ) THEN
    ALTER TABLE public.sales ADD CONSTRAINT sales_status_check
      CHECK (status IN ('completed','cancelled'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid='public.sales'::regclass AND conname='sales_source_check'
  ) THEN
    ALTER TABLE public.sales ADD CONSTRAINT sales_source_check
      CHECK (source IN ('scanner','manual'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS sales_status_created_at_idx
  ON public.sales(status, created_at DESC);

CREATE TABLE IF NOT EXISTS private.profit_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_key text NOT NULL UNIQUE,
  event_type text NOT NULL CHECK (event_type IN ('opening_balance','sale_profit','sale_reversal','manual_adjustment')),
  sale_id uuid REFERENCES public.sales(id) ON DELETE CASCADE,
  amount numeric(14,2) NOT NULL,
  note text,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX IF NOT EXISTS profit_ledger_sale_event_unique
  ON private.profit_ledger(sale_id,event_type)
  WHERE sale_id IS NOT NULL;
ALTER TABLE private.profit_ledger ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS private.sale_cancellations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sale_id uuid NOT NULL UNIQUE REFERENCES public.sales(id) ON DELETE CASCADE,
  original_amount numeric(14,2) NOT NULL,
  original_cost numeric(14,2) NOT NULL,
  reversed_profit numeric(14,2) NOT NULL,
  reason text,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE private.sale_cancellations ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS private.cancelled_scan_keys (
  idempotency_key uuid PRIMARY KEY,
  data_epoch uuid NOT NULL,
  scanned_at timestamptz NOT NULL,
  requested_at timestamptz NOT NULL,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE private.cancelled_scan_keys ENABLE ROW LEVEL SECURITY;

-- Keep the currently displayed total profit exactly unchanged at migration time.
INSERT INTO private.profit_ledger(event_key,event_type,amount,note)
SELECT 'legacy-opening-balance','opening_balance',
       round(ps.baseline_amount + COALESCE((
         SELECT sum(s.total_amount-s.total_cost)
         FROM public.sales s
         WHERE s.created_at > ps.effective_from
           AND s.status='completed'
       ),0),2),
       'Opening balance transferred from existing profit baseline'
FROM public.profit_settings ps
WHERE ps.id=true
  AND NOT EXISTS (SELECT 1 FROM private.profit_ledger);

CREATE OR REPLACE FUNCTION private.get_total_profit()
RETURNS numeric
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE v_total numeric(14,2);
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid())) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;
  SELECT COALESCE(sum(amount),0)::numeric(14,2) INTO v_total
  FROM private.profit_ledger;
  RETURN COALESCE(v_total,0);
END;
$function$;

CREATE OR REPLACE FUNCTION private.set_total_profit_baseline(p_amount numeric)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_current numeric(14,2);
  v_delta numeric(14,2);
  v_id uuid := gen_random_uuid();
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid()) AND role='super_admin') THEN
    RAISE EXCEPTION 'Only Super Admin can adjust total profit';
  END IF;
  IF p_amount IS NULL OR p_amount < 0 OR p_amount > 999999999999.99 THEN
    RAISE EXCEPTION 'Enter a valid non-negative profit amount';
  END IF;
  SELECT COALESCE(sum(amount),0)::numeric(14,2) INTO v_current FROM private.profit_ledger;
  v_delta := round(p_amount-v_current,2);
  IF v_delta <> 0 THEN
    INSERT INTO private.profit_ledger(event_key,event_type,amount,note,actor_id)
    VALUES('manual-adjustment:'||v_id::text,'manual_adjustment',v_delta,
           'Admin set total profit to '||round(p_amount,2)::text,(SELECT auth.uid()));
  END IF;
  UPDATE public.profit_settings
    SET baseline_amount=round(p_amount,2), effective_from=clock_timestamp(),
        updated_at=clock_timestamp(), updated_by=(SELECT auth.uid())
    WHERE id=true;
  INSERT INTO public.audit_logs(actor_id,action,entity_type,details)
  VALUES((SELECT auth.uid()),'total_profit_adjusted','profit_ledger',
         jsonb_build_object('previous_total',v_current,'target_total',round(p_amount,2),'adjustment',v_delta));
  RETURN jsonb_build_object('total_profit',round(p_amount,2),'adjustment',v_delta);
END;
$function$;

-- Disable the previous scanner signatures: old clients cannot upload transactions
-- without a business-period epoch after the safe-reset routine has run.
DROP FUNCTION IF EXISTS public.record_barcode_sale_at(text,uuid,timestamptz);
DROP FUNCTION IF EXISTS private.record_barcode_sale_at(text,uuid,timestamptz);
DROP FUNCTION IF EXISTS public.record_barcode_sale(text,uuid);
DROP FUNCTION IF EXISTS private.record_barcode_sale(text,uuid);

CREATE OR REPLACE FUNCTION private.record_barcode_sale_at(
  p_barcode text,
  p_idempotency_key uuid,
  p_scanned_at timestamptz,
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
  q integer;
  v_sale uuid;
  v_amount numeric(12,2);
  v_cost numeric(12,2);
  v_scan_time timestamptz := COALESCE(p_scanned_at,clock_timestamp());
  v_epoch uuid;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid())) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;
  SELECT data_epoch INTO v_epoch FROM public.system_setup WHERE id=true FOR SHARE;
  IF p_data_epoch IS NULL OR p_data_epoch IS DISTINCT FROM v_epoch THEN
    RAISE EXCEPTION 'This offline scan belongs to an older business period and cannot be synchronized';
  END IF;
  IF NOT (SELECT initialized FROM public.system_setup WHERE id=true) THEN
    RAISE EXCEPTION 'Opening stock setup is not complete';
  END IF;
  IF NOT (SELECT setup_complete FROM public.fridge_settings WHERE id=true) THEN
    RAISE EXCEPTION 'First-time fridge stock setup is not complete';
  END IF;
  IF p_idempotency_key IS NULL OR p_barcode IS NULL OR btrim(p_barcode)='' THEN
    RAISE EXCEPTION 'Barcode and idempotency key are required';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_idempotency_key::text,0));
  IF EXISTS (SELECT 1 FROM private.cancelled_scan_keys WHERE idempotency_key=p_idempotency_key AND data_epoch=v_epoch) THEN
    RETURN jsonb_build_object('duplicate',true,'cancelled',true,'status','cancelled','idempotency_key',p_idempotency_key);
  END IF;

  INSERT INTO public.sales(idempotency_key,total_amount,total_cost,actor_id,created_at,status,source)
  VALUES(p_idempotency_key,0,0,(SELECT auth.uid()),v_scan_time,'completed','scanner')
  ON CONFLICT(idempotency_key) DO NOTHING
  RETURNING id INTO v_sale;

  IF v_sale IS NULL THEN
    SELECT * INTO s FROM public.sales WHERE idempotency_key=p_idempotency_key;
    RETURN jsonb_build_object('duplicate',true,'amount',s.total_amount,'sale_id',s.id,'status',s.status,'scanned_at',s.created_at);
  END IF;

  PERFORM private.snapshot_fridge_daily_opening();
  SELECT * INTO p FROM public.products
  WHERE barcode=regexp_replace(p_barcode,'[[:space:]]','','g') AND is_active=true;
  IF NOT FOUND THEN RAISE EXCEPTION 'Unknown barcode'; END IF;

  UPDATE public.inventory_balances
    SET quantity=quantity-1,updated_at=clock_timestamp()
    WHERE product_id=p.id AND location='fridge' AND quantity>=1
    RETURNING quantity INTO q;
  IF NOT FOUND THEN RAISE EXCEPTION 'No fridge stock available for %',p.name; END IF;

  v_amount:=p.selling_price;
  v_cost:=p.purchase_cost;
  INSERT INTO public.sale_items(sale_id,product_id,quantity,selling_price_snapshot,purchase_cost_snapshot,line_total,line_cost)
  VALUES(v_sale,p.id,1,v_amount,v_cost,v_amount,v_cost);
  UPDATE public.sales SET total_amount=v_amount,total_cost=v_cost WHERE id=v_sale;
  INSERT INTO public.stock_movements(product_id,from_location,quantity,movement_type,reference_id,actor_id,created_at)
  VALUES(p.id,'fridge',1,'sale',v_sale,(SELECT auth.uid()),v_scan_time);
  INSERT INTO private.profit_ledger(event_key,event_type,sale_id,amount,note,actor_id)
  VALUES('sale-profit:'||v_sale::text,'sale_profit',v_sale,round(v_amount-v_cost,2),'Scanner sale profit',(SELECT auth.uid()))
  ON CONFLICT DO NOTHING;

  RETURN jsonb_build_object('duplicate',false,'sale_id',v_sale,'amount',v_amount,'cost',v_cost,
                            'product',p.name,'scanned_at',v_scan_time,'status','completed');
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_barcode_sale_at(
  p_barcode text,p_idempotency_key uuid,p_scanned_at timestamptz,p_data_epoch uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid())) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;
  RETURN private.record_barcode_sale_at(p_barcode,p_idempotency_key,p_scanned_at,p_data_epoch);
END;
$function$;

CREATE OR REPLACE FUNCTION private.record_manual_sale(
  p_product_id uuid,p_quantity integer,p_sold_at timestamptz,p_idempotency_key uuid,p_data_epoch uuid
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
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid()) AND role='super_admin') THEN
    RAISE EXCEPTION 'Only Super Admin can record manual sales';
  END IF;
  IF p_quantity IS NULL OR p_quantity<=0 OR p_quantity>100000 OR p_sold_at IS NULL OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'Enter a valid quantity, actual sale time and unique transaction ID';
  END IF;
  SELECT data_epoch INTO v_epoch FROM public.system_setup WHERE id=true FOR SHARE;
  IF p_data_epoch IS NULL OR p_data_epoch IS DISTINCT FROM v_epoch THEN
    RAISE EXCEPTION 'Business period has changed; reload the app before recording this sale';
  END IF;
  IF NOT (SELECT initialized FROM public.system_setup WHERE id=true) OR NOT (SELECT setup_complete FROM public.fridge_settings WHERE id=true) THEN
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
  VALUES(p.id,'fridge',p_quantity,'sale',v_sale,'Manual sale',(SELECT auth.uid()),p_sold_at);
  INSERT INTO private.profit_ledger(event_key,event_type,sale_id,amount,note,actor_id)
  VALUES('sale-profit:'||v_sale::text,'sale_profit',v_sale,round(v_total-v_cost,2),'Manual sale profit',(SELECT auth.uid()))
  ON CONFLICT DO NOTHING;
  RETURN jsonb_build_object('duplicate',false,'sale_id',v_sale,'amount',v_total,'cost',v_cost,
                            'product',p.name,'status','completed','source','manual');
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_manual_sale(
  p_product_id uuid,p_quantity integer,p_sold_at timestamptz,p_idempotency_key uuid,p_data_epoch uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid()) AND role='super_admin') THEN
    RAISE EXCEPTION 'Only Super Admin can record manual sales';
  END IF;
  RETURN private.record_manual_sale(p_product_id,p_quantity,p_sold_at,p_idempotency_key,p_data_epoch);
END;
$function$;

CREATE OR REPLACE FUNCTION private.cancel_sale(p_sale_id uuid,p_reason text DEFAULT NULL,p_requested_at timestamptz DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  s public.sales%rowtype;
  it record;
  v_profit numeric(14,2);
  v_now timestamptz := clock_timestamp();
  v_cancel_time timestamptz := COALESCE(p_requested_at,clock_timestamp());
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid())) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;
  SELECT * INTO s FROM public.sales WHERE id=p_sale_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sale not found'; END IF;
  IF s.status='cancelled' OR EXISTS(SELECT 1 FROM private.sale_cancellations WHERE sale_id=p_sale_id) THEN
    RETURN jsonb_build_object('duplicate',true,'sale_id',p_sale_id,'status','cancelled');
  END IF;
  IF s.status<>'completed' THEN RAISE EXCEPTION 'Only completed sales can be cancelled'; END IF;
  IF v_cancel_time<s.created_at OR v_cancel_time>s.created_at+interval '3 minutes' THEN
    RAISE EXCEPTION 'The 3-minute sale cancellation window has expired';
  END IF;
  SELECT COALESCE(sum(line_total-line_cost),0)::numeric(14,2) INTO v_profit
  FROM public.sale_items WHERE sale_id=p_sale_id;
  INSERT INTO private.sale_cancellations(sale_id,original_amount,original_cost,reversed_profit,reason,actor_id)
  VALUES(p_sale_id,s.total_amount,s.total_cost,v_profit,p_reason,(SELECT auth.uid()));

  FOR it IN SELECT product_id,quantity FROM public.sale_items WHERE sale_id=p_sale_id LOOP
    UPDATE public.inventory_balances SET quantity=quantity+it.quantity,updated_at=v_now
    WHERE product_id=it.product_id AND location='fridge';
    IF NOT FOUND THEN RAISE EXCEPTION 'Fridge balance missing for product %',it.product_id; END IF;
    INSERT INTO public.stock_movements(product_id,to_location,quantity,movement_type,reference_id,notes,actor_id,created_at)
    VALUES(it.product_id,'fridge',it.quantity,'adjustment',p_sale_id,'Sale cancellation stock restoration',(SELECT auth.uid()),v_now);
  END LOOP;
  UPDATE public.sales SET status='cancelled',cancelled_at=v_now,cancelled_by=(SELECT auth.uid()),
    cancellation_reason=COALESCE(p_reason,'Customer returned sale') WHERE id=p_sale_id;
  INSERT INTO private.profit_ledger(event_key,event_type,sale_id,amount,note,actor_id)
  VALUES('sale-reversal:'||p_sale_id::text,'sale_reversal',p_sale_id,-v_profit,'Cancelled sale profit reversal',(SELECT auth.uid()))
  ON CONFLICT DO NOTHING;
  INSERT INTO public.audit_logs(actor_id,action,entity_type,details)
  VALUES((SELECT auth.uid()),'sale_cancelled','sales',jsonb_build_object('sale_id',p_sale_id,'amount',s.total_amount,'profit_reversed',v_profit));
  RETURN jsonb_build_object('duplicate',false,'sale_id',p_sale_id,'status','cancelled',
                            'amount_reversed',s.total_amount,'profit_reversed',v_profit);
END;
$function$;

CREATE OR REPLACE FUNCTION public.cancel_sale(p_sale_id uuid,p_reason text DEFAULT NULL,p_requested_at timestamptz DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid())) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;
  RETURN private.cancel_sale(p_sale_id,p_reason,p_requested_at);
END;
$function$;

CREATE OR REPLACE FUNCTION private.cancel_pending_scan(
  p_idempotency_key uuid,p_data_epoch uuid,p_scanned_at timestamptz,p_requested_at timestamptz,p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_epoch uuid;
  s public.sales%rowtype;
  v_result jsonb;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid())) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;
  IF p_idempotency_key IS NULL OR p_scanned_at IS NULL OR p_requested_at IS NULL THEN
    RAISE EXCEPTION 'Scan ID, scan time and cancellation request time are required';
  END IF;
  IF p_requested_at<p_scanned_at OR p_requested_at>p_scanned_at+interval '3 minutes' THEN
    RAISE EXCEPTION 'The cancellation request must be made within 3 minutes of the scan';
  END IF;
  SELECT data_epoch INTO v_epoch FROM public.system_setup WHERE id=true FOR SHARE;
  IF p_data_epoch IS NULL OR p_data_epoch IS DISTINCT FROM v_epoch THEN
    RAISE EXCEPTION 'This pending scan belongs to an older business period';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_idempotency_key::text,0));
  SELECT * INTO s FROM public.sales WHERE idempotency_key=p_idempotency_key FOR UPDATE;
  IF FOUND THEN
    IF s.created_at<>p_scanned_at THEN
      RAISE EXCEPTION 'The scan timestamp does not match its saved transaction';
    END IF;
    v_result:=private.cancel_sale(s.id,COALESCE(p_reason,'Offline pending sale cancelled'),p_requested_at);
    RETURN v_result||jsonb_build_object('cancelled',true,'resolved_existing_sale',true);
  END IF;
  INSERT INTO private.cancelled_scan_keys(idempotency_key,data_epoch,scanned_at,requested_at,actor_id)
  VALUES(p_idempotency_key,v_epoch,p_scanned_at,p_requested_at,(SELECT auth.uid()))
  ON CONFLICT(idempotency_key) DO NOTHING;
  RETURN jsonb_build_object('cancelled',true,'sale_created',false,'idempotency_key',p_idempotency_key);
END;
$function$;

CREATE OR REPLACE FUNCTION public.cancel_pending_scan(
  p_idempotency_key uuid,p_data_epoch uuid,p_scanned_at timestamptz,p_requested_at timestamptz,p_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid())) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;
  RETURN private.cancel_pending_scan(p_idempotency_key,p_data_epoch,p_scanned_at,p_requested_at,p_reason);
END;
$function$;

CREATE OR REPLACE FUNCTION private.set_product_fridge_reminder(p_product_id uuid,p_enabled boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid()) AND role='super_admin') THEN
    RAISE EXCEPTION 'Only Super Admin can change Fridge reminder settings';
  END IF;
  IF p_enabled IS NULL THEN RAISE EXCEPTION 'Reminder enabled setting is required'; END IF;
  UPDATE public.products SET fridge_reminder_enabled=p_enabled,updated_at=clock_timestamp()
  WHERE id=p_product_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Product not found'; END IF;
  RETURN jsonb_build_object('product_id',p_product_id,'fridge_reminder_enabled',p_enabled);
END;
$function$;

CREATE OR REPLACE FUNCTION public.set_product_fridge_reminder(p_product_id uuid,p_enabled boolean)
RETURNS jsonb
LANGUAGE sql
SET search_path TO ''
AS $function$
  SELECT private.set_product_fridge_reminder(p_product_id,p_enabled);
$function$;

-- Reports exclude cancelled sales, while retaining expense handling as before.
CREATE OR REPLACE FUNCTION private.get_business_report(p_start_date date,p_end_date date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE result jsonb;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid())) OR p_end_date<p_start_date OR p_end_date-p_start_date>3660 THEN
    RAISE EXCEPTION 'Invalid report range';
  END IF;
  WITH daily AS (
    SELECT (s.created_at AT TIME ZONE 'Asia/Kolkata')::date sale_day,
      sum(s.total_amount) day_sales,sum(s.total_cost) day_cost,count(distinct s.id) transactions,
      COALESCE(sum(i.quantity),0) units
    FROM public.sales s LEFT JOIN public.sale_items i ON i.sale_id=s.id
    WHERE s.status='completed'
      AND (s.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN p_start_date AND p_end_date
    GROUP BY 1
  ), prods AS (
    SELECT p.id,p.name,sum(i.quantity) units,sum(i.line_total) sales,sum(i.line_total-i.line_cost) profit
    FROM public.sale_items i JOIN public.sales s ON s.id=i.sale_id JOIN public.products p ON p.id=i.product_id
    WHERE s.status='completed'
      AND (s.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN p_start_date AND p_end_date
    GROUP BY p.id,p.name
  ), hourly AS (
    SELECT extract(hour FROM s.created_at AT TIME ZONE 'Asia/Kolkata')::integer sale_hour,
      sum(s.total_amount) hour_sales,COALESCE(sum(i.quantity),0) units
    FROM public.sales s LEFT JOIN public.sale_items i ON i.sale_id=s.id
    WHERE s.status='completed'
      AND (s.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN p_start_date AND p_end_date
    GROUP BY 1
  ), expense_total AS (
    SELECT COALESCE(sum(amount),0) amount FROM public.expenses WHERE expense_date BETWEEN p_start_date AND p_end_date
  )
  SELECT jsonb_build_object(
    'start_date',p_start_date,'end_date',p_end_date,
    'sales',COALESCE((SELECT sum(day_sales) FROM daily),0),
    'cost_of_goods_sold',COALESCE((SELECT sum(day_cost) FROM daily),0),
    'gross_profit',COALESCE((SELECT sum(day_sales-day_cost) FROM daily),0),
    'expenses',(SELECT amount FROM expense_total),
    'transactions',COALESCE((SELECT sum(transactions) FROM daily),0),
    'units',COALESCE((SELECT sum(units) FROM daily),0),
    'daily',COALESCE((SELECT jsonb_agg(jsonb_build_object('date',sale_day,'sales',day_sales,'units',units,'transactions',transactions,'gross_profit',day_sales-day_cost) ORDER BY sale_day) FROM daily),'[]'::jsonb),
    'products',COALESCE((SELECT jsonb_agg(jsonb_build_object('product_id',id,'name',name,'units',units,'sales',sales,'profit',profit) ORDER BY sales DESC) FROM prods),'[]'::jsonb),
    'hourly',COALESCE((SELECT jsonb_agg(jsonb_build_object('hour',sale_hour,'sales',hour_sales,'units',units) ORDER BY sale_hour) FROM hourly),'[]'::jsonb)
  ) INTO result;
  RETURN result;
END;
$function$;

CREATE OR REPLACE FUNCTION private.reset_business_data(p_confirmation text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_epoch uuid := gen_random_uuid();
  v_counts jsonb;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid()) AND role='super_admin') THEN
    RAISE EXCEPTION 'Only Super Admin can reset business data';
  END IF;
  IF p_confirmation IS DISTINCT FROM 'RESET YASH BEER SHOP DATA' THEN
    RAISE EXCEPTION 'Type RESET YASH BEER SHOP DATA exactly to confirm';
  END IF;

  SELECT jsonb_build_object(
    'sales',(SELECT count(*) FROM public.sales),
    'sale_items',(SELECT count(*) FROM public.sale_items),
    'expenses',(SELECT count(*) FROM public.expenses),
    'purchases',(SELECT count(*) FROM public.purchases),
    'stock_movements',(SELECT count(*) FROM public.stock_movements),
    'scanner_events',(SELECT count(*) FROM public.scanner_events),
    'fridge_daily_openings',(SELECT count(*) FROM public.fridge_daily_openings),
    'cancelled_scan_keys',(SELECT count(*) FROM private.cancelled_scan_keys)
  ) INTO v_counts;

  DELETE FROM private.sale_cancellations;
  DELETE FROM private.cancelled_scan_keys;
  DELETE FROM private.profit_ledger;
  DELETE FROM public.sale_items;
  DELETE FROM public.sales;
  DELETE FROM public.expenses;
  DELETE FROM public.purchases;
  DELETE FROM public.stock_movements;
  DELETE FROM public.scanner_events;
  DELETE FROM public.fridge_daily_openings;
  UPDATE public.inventory_balances SET quantity=0,updated_at=clock_timestamp();
  UPDATE public.profit_settings
    SET baseline_amount=0,effective_from=clock_timestamp(),updated_at=clock_timestamp(),updated_by=(SELECT auth.uid())
    WHERE id=true;
  UPDATE public.system_setup
    SET initialized=false,starting_date=NULL,initialized_by=NULL,initialized_at=NULL,data_epoch=v_epoch
    WHERE id=true;
  UPDATE public.fridge_settings
    SET setup_complete=false,complimentary_stock=0,updated_at=clock_timestamp(),updated_by=(SELECT auth.uid())
    WHERE id=true;

  INSERT INTO public.audit_logs(actor_id,action,entity_type,details)
  VALUES((SELECT auth.uid()),'business_data_reset','business_data',
         jsonb_build_object('cleared',v_counts,'new_data_epoch',v_epoch,'catalogue_preserved',true,'configuration_preserved',true));

  RETURN jsonb_build_object('reset',true,'data_epoch',v_epoch,'cleared',v_counts,
                            'preserved',jsonb_build_array('products','barcodes','prices','case_capacity','profiles','auth','scanner_settings','fridge_reminder_settings','storage_images'),
                            'remaining_cancelled_scan_markers',(SELECT count(*) FROM private.cancelled_scan_keys));
END;
$function$;

CREATE OR REPLACE FUNCTION public.reset_business_data(p_confirmation text)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid()) AND role='super_admin') THEN
    RAISE EXCEPTION 'Only Super Admin can reset business data';
  END IF;
  RETURN private.reset_business_data(p_confirmation);
END;
$function$;

GRANT EXECUTE ON FUNCTION private.get_total_profit() TO authenticated;
GRANT EXECUTE ON FUNCTION private.set_total_profit_baseline(numeric) TO authenticated;
GRANT EXECUTE ON FUNCTION private.record_barcode_sale_at(text,uuid,timestamptz,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION private.record_manual_sale(uuid,integer,timestamptz,uuid,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION private.cancel_sale(uuid,text,timestamptz) TO authenticated;
GRANT EXECUTE ON FUNCTION private.cancel_pending_scan(uuid,uuid,timestamptz,timestamptz,text) TO authenticated;
GRANT EXECUTE ON FUNCTION private.set_product_fridge_reminder(uuid,boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION private.get_business_report(date,date) TO authenticated;
GRANT EXECUTE ON FUNCTION private.reset_business_data(text) TO authenticated;

REVOKE ALL ON FUNCTION private.get_total_profit() FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION private.set_total_profit_baseline(numeric) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION private.record_barcode_sale_at(text,uuid,timestamptz,uuid) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION private.record_manual_sale(uuid,integer,timestamptz,uuid,uuid) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION private.cancel_sale(uuid,text,timestamptz) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION private.cancel_pending_scan(uuid,uuid,timestamptz,timestamptz,text) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION private.set_product_fridge_reminder(uuid,boolean) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION private.get_business_report(date,date) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION private.reset_business_data(text) FROM PUBLIC,anon;

GRANT EXECUTE ON FUNCTION public.record_barcode_sale_at(text,uuid,timestamptz,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_manual_sale(uuid,integer,timestamptz,uuid,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_sale(uuid,text,timestamptz) TO authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_pending_scan(uuid,uuid,timestamptz,timestamptz,text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.set_product_fridge_reminder(uuid,boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.reset_business_data(text) TO authenticated;

REVOKE ALL ON FUNCTION public.record_barcode_sale_at(text,uuid,timestamptz,uuid) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.record_manual_sale(uuid,integer,timestamptz,uuid,uuid) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.cancel_sale(uuid,text,timestamptz) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.cancel_pending_scan(uuid,uuid,timestamptz,timestamptz,text) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.set_product_fridge_reminder(uuid,boolean) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION public.reset_business_data(text) FROM PUBLIC,anon;

DO $$
BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_publication_tables WHERE pubname='supabase_realtime' AND schemaname='public' AND tablename='products') THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.products;
  END IF;
END $$;

-- Migration deliberately stops here: reset_business_data is provisioned but not executed.
