ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS scanned_at timestamptz;
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS recorded_at timestamptz;
UPDATE public.sales SET recorded_at=created_at WHERE recorded_at IS NULL;
UPDATE public.sales SET scanned_at=created_at WHERE source='scanner' AND scanned_at IS NULL;

CREATE OR REPLACE FUNCTION private.record_manual_sale_at_hour(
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
  v_recorded_at timestamptz := clock_timestamp();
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
  INSERT INTO public.sales(idempotency_key,total_amount,total_cost,actor_id,created_at,recorded_at,status,source)
  VALUES(p_idempotency_key,0,0,(SELECT auth.uid()),p_sold_at,v_recorded_at,'completed','manual')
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
    'product',p.name,'status','completed','source','manual','sold_at',p_sold_at,'recorded_at',v_recorded_at);
END;
$function$;

CREATE OR REPLACE FUNCTION private.record_barcode_sale_at(
  p_barcode text,p_idempotency_key uuid,p_scanned_at timestamptz,p_data_epoch uuid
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
  v_recorded_at timestamptz := clock_timestamp();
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

  INSERT INTO public.sales(idempotency_key,total_amount,total_cost,actor_id,created_at,scanned_at,recorded_at,status,source)
  VALUES(p_idempotency_key,0,0,(SELECT auth.uid()),v_recorded_at,v_scan_time,v_recorded_at,'completed','scanner')
  ON CONFLICT(idempotency_key) DO NOTHING
  RETURNING id INTO v_sale;

  IF v_sale IS NULL THEN
    SELECT * INTO s FROM public.sales WHERE idempotency_key=p_idempotency_key;
    RETURN jsonb_build_object('duplicate',true,'amount',s.total_amount,'sale_id',s.id,'status',s.status,
      'scanned_at',COALESCE(s.scanned_at,s.created_at),'recorded_at',COALESCE(s.recorded_at,s.created_at));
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
  VALUES(p.id,'fridge',1,'sale',v_sale,(SELECT auth.uid()),v_recorded_at);
  INSERT INTO private.profit_ledger(event_key,event_type,sale_id,amount,note,actor_id)
  VALUES('sale-profit:'||v_sale::text,'sale_profit',v_sale,round(v_amount-v_cost,2),'Scanner sale profit',(SELECT auth.uid()))
  ON CONFLICT DO NOTHING;

  RETURN jsonb_build_object('duplicate',false,'sale_id',v_sale,'amount',v_amount,'cost',v_cost,
    'product',p.name,'scanned_at',v_scan_time,'recorded_at',v_recorded_at,'status','completed');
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
  v_sale_time timestamptz;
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
  v_sale_time:=COALESCE(s.scanned_at,s.recorded_at,s.created_at);
  IF v_cancel_time<v_sale_time OR v_cancel_time>v_sale_time+interval '3 minutes' THEN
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
    IF COALESCE(s.scanned_at,s.created_at)<>p_scanned_at THEN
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

GRANT EXECUTE ON FUNCTION private.record_barcode_sale_at(text,uuid,timestamptz,uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION private.cancel_sale(uuid,text,timestamptz) TO authenticated;
GRANT EXECUTE ON FUNCTION private.cancel_pending_scan(uuid,uuid,timestamptz,timestamptz,text) TO authenticated;
REVOKE ALL ON FUNCTION private.record_barcode_sale_at(text,uuid,timestamptz,uuid) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION private.cancel_sale(uuid,text,timestamptz) FROM PUBLIC,anon;
REVOKE ALL ON FUNCTION private.cancel_pending_scan(uuid,uuid,timestamptz,timestamptz,text) FROM PUBLIC,anon;
