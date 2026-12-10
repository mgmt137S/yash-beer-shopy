CREATE OR REPLACE FUNCTION public.get_dashboard_summary()
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_now timestamptz := clock_timestamp();
  v_business_date date := (v_now AT TIME ZONE 'Asia/Kolkata')::date;
  v_result jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid())) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;

  WITH todays_sales AS (
    SELECT s.id,
      COALESCE(s.total_amount,0)::numeric(14,2) AS amount,
      COALESCE(s.total_cost,0)::numeric(14,2) AS cost
    FROM public.sales s
    WHERE s.status='completed'
      AND (s.created_at AT TIME ZONE 'Asia/Kolkata')::date=v_business_date
  ),
  sale_totals AS (
    SELECT COUNT(*)::bigint AS transactions,
      COALESCE(SUM(amount),0)::numeric(14,2) AS sales,
      COALESCE(SUM(cost),0)::numeric(14,2) AS cost
    FROM todays_sales
  ),
  unit_totals AS (
    SELECT COALESCE(SUM(i.quantity),0)::bigint AS units
    FROM public.sale_items i
    JOIN todays_sales s ON s.id=i.sale_id
  ),
  expense_totals AS (
    SELECT COALESCE(SUM(e.amount),0)::numeric(14,2) AS expenses
    FROM public.expenses e
    WHERE e.expense_date=v_business_date
  )
  SELECT jsonb_build_object(
    'business_date',v_business_date,
    'server_time',v_now,
    'sales',st.sales,
    'cost_of_goods_sold',st.cost,
    'gross_profit',(st.sales-st.cost)::numeric(14,2),
    'expenses',et.expenses,
    'transactions',st.transactions,
    'units',ut.units
  )
  INTO v_result
  FROM sale_totals st CROSS JOIN unit_totals ut CROSS JOIN expense_totals et;

  RETURN v_result;
END;
$function$;

GRANT EXECUTE ON FUNCTION public.get_dashboard_summary() TO authenticated;
