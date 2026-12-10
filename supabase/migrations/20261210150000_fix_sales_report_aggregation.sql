CREATE OR REPLACE FUNCTION private.get_business_report(p_start_date date, p_end_date date)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  result jsonb;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid()))
     OR p_start_date IS NULL OR p_end_date IS NULL
     OR p_end_date<p_start_date OR p_end_date-p_start_date>3660 THEN
    RAISE EXCEPTION 'Invalid report range';
  END IF;

  WITH line_totals AS (
    SELECT i.sale_id,
      COALESCE(sum(i.quantity),0)::bigint AS units
    FROM public.sale_items i
    GROUP BY i.sale_id
  ),
  sale_rows AS (
    SELECT s.id,s.created_at,s.total_amount,s.total_cost,
      COALESCE(lt.units,0) AS units
    FROM public.sales s
    LEFT JOIN line_totals lt ON lt.sale_id=s.id
    WHERE s.status='completed'
      AND (s.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN p_start_date AND p_end_date
  ),
  daily AS (
    SELECT (s.created_at AT TIME ZONE 'Asia/Kolkata')::date AS sale_day,
      sum(s.total_amount) AS day_sales,
      sum(s.total_cost) AS day_cost,
      count(*) AS transactions,
      sum(s.units) AS units
    FROM sale_rows s
    GROUP BY 1
  ),
  prods AS (
    SELECT p.id,p.name,sum(i.quantity) AS units,
      sum(i.line_total) AS sales,
      sum(i.line_total-i.line_cost) AS profit
    FROM public.sale_items i
    JOIN public.sales s ON s.id=i.sale_id
    JOIN public.products p ON p.id=i.product_id
    WHERE s.status='completed'
      AND (s.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN p_start_date AND p_end_date
    GROUP BY p.id,p.name
  ),
  hourly AS (
    SELECT extract(hour FROM s.created_at AT TIME ZONE 'Asia/Kolkata')::integer AS sale_hour,
      sum(s.total_amount) AS hour_sales,
      sum(s.units) AS units
    FROM sale_rows s
    GROUP BY 1
  ),
  expense_total AS (
    SELECT COALESCE(sum(amount),0) AS amount
    FROM public.expenses
    WHERE expense_date BETWEEN p_start_date AND p_end_date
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
