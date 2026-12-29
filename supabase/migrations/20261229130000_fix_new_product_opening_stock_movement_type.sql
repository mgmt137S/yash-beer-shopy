-- Correct initial stock movement type to match the existing stock_movements constraint.
-- The products catalogue and inventory balances remain in the same atomic transaction.

CREATE OR REPLACE FUNCTION private.save_product_catalogue_admin_v4(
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
  p_barcode_is_placeholder boolean,
  p_initial_godown_quantity integer,
  p_initial_fridge_quantity integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_result jsonb;
  v_product_id uuid;
  v_created boolean;
BEGIN
  IF p_initial_godown_quantity IS NULL OR p_initial_godown_quantity < 0
     OR p_initial_fridge_quantity IS NULL OR p_initial_fridge_quantity < 0 THEN
    RAISE EXCEPTION 'Initial Godown and Fridge quantities must be whole non-negative units';
  END IF;

  v_result := private.save_product_catalogue_admin_v3(
    p_product_id,p_name,p_barcode,p_case_capacity,p_selling_price,p_purchase_cost,
    p_godown_low_stock,p_fridge_low_stock,p_image_url,p_case_image_url,p_barcode_is_placeholder
  );
  v_product_id := (v_result->>'product_id')::uuid;
  v_created := coalesce((v_result->>'created')::boolean,false);

  IF v_created THEN
    UPDATE public.inventory_balances
    SET quantity=CASE location
      WHEN 'godown' THEN p_initial_godown_quantity
      WHEN 'fridge' THEN p_initial_fridge_quantity
      ELSE quantity END,
      updated_at=clock_timestamp()
    WHERE product_id=v_product_id;

    IF p_initial_godown_quantity > 0 THEN
      INSERT INTO public.stock_movements(product_id,to_location,quantity,movement_type,notes,actor_id)
      VALUES(v_product_id,'godown',p_initial_godown_quantity,'opening','Initial Godown quantity at product creation',(SELECT auth.uid()));
    END IF;
    IF p_initial_fridge_quantity > 0 THEN
      INSERT INTO public.stock_movements(product_id,to_location,quantity,movement_type,notes,actor_id)
      VALUES(v_product_id,'fridge',p_initial_fridge_quantity,'opening','Initial Fridge quantity at product creation',(SELECT auth.uid()));
    END IF;
  END IF;

  RETURN v_result;
END;
$function$;
