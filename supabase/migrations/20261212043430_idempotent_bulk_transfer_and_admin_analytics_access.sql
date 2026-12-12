CREATE TABLE IF NOT EXISTS private.fridge_transfer_batches (
  idempotency_key uuid PRIMARY KEY,
  actor_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  result jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE private.fridge_transfer_batches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.fridge_transfer_batches FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.transfer_many_to_fridge(p_idempotency_key uuid,p_transfers jsonb,p_notes text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_item record; v_result jsonb := '[]'::jsonb; v_count integer; v_existing jsonb; v_inserted integer;
BEGIN
  IF (SELECT auth.uid()) IS NULL OR NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid())) THEN RAISE EXCEPTION 'Not authorized'; END IF;
  IF p_idempotency_key IS NULL THEN RAISE EXCEPTION 'An idempotency key is required'; END IF;
  IF jsonb_typeof(p_transfers)<>'array' THEN RAISE EXCEPTION 'Transfers must be an array'; END IF;
  v_count:=jsonb_array_length(p_transfers);
  IF v_count<1 OR v_count>50 THEN RAISE EXCEPTION 'Select between 1 and 50 products'; END IF;
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(p_transfers) AS x(value) GROUP BY x.value->>'product_id' HAVING count(*)>1) THEN
    RAISE EXCEPTION 'A product can appear only once in a bulk transfer';
  END IF;
  INSERT INTO private.fridge_transfer_batches(idempotency_key,actor_id) VALUES(p_idempotency_key,(SELECT auth.uid())) ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_inserted=ROW_COUNT;
  IF v_inserted=0 THEN
    SELECT result INTO v_existing FROM private.fridge_transfer_batches
    WHERE idempotency_key=p_idempotency_key AND actor_id=(SELECT auth.uid()) FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Idempotency key is already used by another account'; END IF;
    IF v_existing IS NULL THEN RAISE EXCEPTION 'Transfer batch is incomplete; use a new request key'; END IF;
    RETURN v_existing||jsonb_build_object('duplicate',true);
  END IF;
  FOR v_item IN SELECT (x.value->>'product_id')::uuid AS product_id,(x.value->>'quantity')::integer AS quantity
    FROM jsonb_array_elements(p_transfers) AS x(value) ORDER BY (x.value->>'product_id')::uuid
  LOOP
    IF v_item.product_id IS NULL OR v_item.quantity IS NULL OR v_item.quantity<=0 THEN RAISE EXCEPTION 'Every transfer needs a product and a positive whole quantity'; END IF;
    v_result:=v_result||jsonb_build_array(jsonb_build_object('product_id',v_item.product_id,'result',private.transfer_to_fridge(v_item.product_id,v_item.quantity,p_notes)));
  END LOOP;
  v_existing:=jsonb_build_object('transferred_products',v_count,'items',v_result,'duplicate',false);
  UPDATE private.fridge_transfer_batches SET result=v_existing WHERE idempotency_key=p_idempotency_key;
  RETURN v_existing;
END;
$function$;

CREATE OR REPLACE FUNCTION public.transfer_many_to_fridge(p_idempotency_key uuid,p_transfers jsonb,p_notes text DEFAULT NULL)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $function$ SELECT private.transfer_many_to_fridge(p_idempotency_key,p_transfers,p_notes); $function$;

REVOKE ALL ON FUNCTION private.transfer_many_to_fridge(uuid,jsonb,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION private.transfer_many_to_fridge(uuid,jsonb,text) TO authenticated;
REVOKE ALL ON FUNCTION public.transfer_many_to_fridge(uuid,jsonb,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.transfer_many_to_fridge(uuid,jsonb,text) TO authenticated;

CREATE OR REPLACE FUNCTION private.get_recent_analytics_snapshots(p_days integer DEFAULT 30)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_result jsonb;
BEGIN
  IF (SELECT auth.uid()) IS NULL OR NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid()) AND role='super_admin') THEN
    RAISE EXCEPTION 'Only Super Admin can view scheduled analytics';
  END IF;
  IF p_days IS NULL OR p_days<1 OR p_days>366 THEN RAISE EXCEPTION 'Days must be between 1 and 366'; END IF;
  SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.business_date DESC),'[]'::jsonb) INTO v_result
  FROM private.daily_analytics_snapshots s
  WHERE s.business_date>=((clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date-(p_days-1));
  RETURN v_result;
END;
$function$;