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
  IF p.barcode_is_placeholder THEN
    RAISE EXCEPTION 'Placeholder barcode cannot be used for sales. Replace it with a verified manufacturer barcode.';
  END IF;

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
