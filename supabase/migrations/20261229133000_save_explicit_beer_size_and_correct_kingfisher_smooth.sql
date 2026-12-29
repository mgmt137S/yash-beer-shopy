CREATE OR REPLACE FUNCTION private.save_product_catalogue_admin_v5(
  p_product_id uuid,
  p_name text,
  p_size_ml integer,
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
  v_brand text;
BEGIN
  IF p_size_ml IS NULL OR p_size_ml < 100 OR p_size_ml > 2000 THEN
    RAISE EXCEPTION 'Product size must be between 100 and 2000 ml';
  END IF;

  v_result := private.save_product_catalogue_admin_v4(
    p_product_id,p_name,p_barcode,p_case_capacity,p_selling_price,p_purchase_cost,
    p_godown_low_stock,p_fridge_low_stock,p_image_url,p_case_image_url,
    p_barcode_is_placeholder,p_initial_godown_quantity,p_initial_fridge_quantity
  );
  v_product_id := (v_result->>'product_id')::uuid;
  v_brand := NULLIF(btrim(regexp_replace(btrim(p_name), '[[:space:]]*[0-9]{2,4}[[:space:]]*ml[[:space:]]*$', '', 'i')), '');

  UPDATE public.products
  SET size_ml=p_size_ml,
      brand=coalesce(v_brand,btrim(p_name)),
      updated_at=clock_timestamp()
  WHERE id=v_product_id;

  RETURN v_result;
END;
$function$;

-- Correct the just-added Kingfisher Smooth catalogue metadata only.
-- Existing Godown/Fridge quantities, movements, sales and prices are untouched.
UPDATE public.products
SET size_ml=500,
    brand='Kingfisher smooth',
    updated_at=clock_timestamp()
WHERE id='1eab63d8-1307-4898-826b-716df221a437'
  AND lower(name)='kingfisher smooth 500ml';
