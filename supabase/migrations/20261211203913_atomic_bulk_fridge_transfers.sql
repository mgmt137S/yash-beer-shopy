CREATE OR REPLACE FUNCTION private.transfer_many_to_fridge(p_transfers jsonb, p_notes text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_item record;
  v_result jsonb := '[]'::jsonb;
  v_count integer;
BEGIN
  IF (SELECT auth.uid()) IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = (SELECT auth.uid())
  ) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;
  IF jsonb_typeof(p_transfers) <> 'array' THEN
    RAISE EXCEPTION 'Transfers must be an array';
  END IF;
  v_count := jsonb_array_length(p_transfers);
  IF v_count < 1 OR v_count > 50 THEN
    RAISE EXCEPTION 'Select between 1 and 50 products';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_transfers) AS x(value)
    GROUP BY x.value->>'product_id' HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'A product can appear only once in a bulk transfer';
  END IF;
  FOR v_item IN
    SELECT (x.value->>'product_id')::uuid AS product_id,
           (x.value->>'quantity')::integer AS quantity
    FROM jsonb_array_elements(p_transfers) AS x(value)
    ORDER BY (x.value->>'product_id')::uuid
  LOOP
    IF v_item.product_id IS NULL OR v_item.quantity IS NULL OR v_item.quantity <= 0 THEN
      RAISE EXCEPTION 'Every transfer needs a product and a positive whole quantity';
    END IF;
    v_result := v_result || jsonb_build_array(jsonb_build_object(
      'product_id', v_item.product_id,
      'result', private.transfer_to_fridge(v_item.product_id, v_item.quantity, p_notes)
    ));
  END LOOP;
  RETURN jsonb_build_object('transferred_products', v_count, 'items', v_result);
END;
$function$;

CREATE OR REPLACE FUNCTION public.transfer_many_to_fridge(p_transfers jsonb, p_notes text DEFAULT NULL)
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT private.transfer_many_to_fridge(p_transfers, p_notes);
$function$;

REVOKE ALL ON FUNCTION private.transfer_many_to_fridge(jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.transfer_many_to_fridge(jsonb, text) TO authenticated;
REVOKE ALL ON FUNCTION public.transfer_many_to_fridge(jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.transfer_many_to_fridge(jsonb, text) TO authenticated;
