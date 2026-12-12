CREATE TABLE IF NOT EXISTS private.daily_analytics_snapshots (
  business_date date PRIMARY KEY,
  sales numeric(14,2) NOT NULL DEFAULT 0,
  cost_of_goods_sold numeric(14,2) NOT NULL DEFAULT 0,
  gross_profit numeric(14,2) NOT NULL DEFAULT 0,
  expenses numeric(14,2) NOT NULL DEFAULT 0,
  transactions bigint NOT NULL DEFAULT 0,
  units bigint NOT NULL DEFAULT 0,
  product_summary jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE private.daily_analytics_snapshots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.daily_analytics_snapshots FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION private.refresh_daily_analytics_snapshot(p_business_date date DEFAULT ((clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date))
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_row private.daily_analytics_snapshots%ROWTYPE;
BEGIN
  IF p_business_date IS NULL THEN RAISE EXCEPTION 'Business date is required'; END IF;
  WITH completed_sales AS (
    SELECT s.id,s.total_amount,s.total_cost FROM public.sales s
    WHERE s.status='completed' AND (s.created_at AT TIME ZONE 'Asia/Kolkata')::date=p_business_date
  ),
  product_totals AS (
    SELECT i.product_id,p.name,sum(i.quantity)::bigint AS units,
      sum(i.line_total)::numeric(14,2) AS sales,
      sum(i.line_total-i.line_cost)::numeric(14,2) AS profit
    FROM public.sale_items i JOIN completed_sales s ON s.id=i.sale_id
    JOIN public.products p ON p.id=i.product_id GROUP BY i.product_id,p.name
  )
  INSERT INTO private.daily_analytics_snapshots(
    business_date,sales,cost_of_goods_sold,gross_profit,expenses,transactions,units,product_summary,updated_at
  )
  SELECT p_business_date,
    COALESCE((SELECT sum(total_amount) FROM completed_sales),0),
    COALESCE((SELECT sum(total_cost) FROM completed_sales),0),
    COALESCE((SELECT sum(total_amount-total_cost) FROM completed_sales),0),
    COALESCE((SELECT sum(e.amount) FROM public.expenses e WHERE e.expense_date=p_business_date),0),
    (SELECT count(*) FROM completed_sales),
    COALESCE((SELECT sum(i.quantity) FROM public.sale_items i JOIN completed_sales s ON s.id=i.sale_id),0),
    COALESCE((SELECT jsonb_agg(jsonb_build_object('product_id',product_id,'name',name,'units',units,'sales',sales,'profit',profit) ORDER BY sales DESC) FROM product_totals),'[]'::jsonb),
    clock_timestamp()
  ON CONFLICT (business_date) DO UPDATE SET
    sales=EXCLUDED.sales,cost_of_goods_sold=EXCLUDED.cost_of_goods_sold,
    gross_profit=EXCLUDED.gross_profit,expenses=EXCLUDED.expenses,
    transactions=EXCLUDED.transactions,units=EXCLUDED.units,
    product_summary=EXCLUDED.product_summary,updated_at=clock_timestamp()
  RETURNING * INTO v_row;
  RETURN jsonb_build_object('business_date',v_row.business_date,'sales',v_row.sales,
    'cost_of_goods_sold',v_row.cost_of_goods_sold,'gross_profit',v_row.gross_profit,
    'expenses',v_row.expenses,'transactions',v_row.transactions,'units',v_row.units,
    'product_summary',v_row.product_summary);
END;
$function$;

CREATE OR REPLACE FUNCTION private.get_recent_analytics_snapshots(p_days integer DEFAULT 30)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE v_result jsonb;
BEGIN
  IF (SELECT auth.uid()) IS NULL OR NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid())) THEN
    RAISE EXCEPTION 'Not authorized';
  END IF;
  IF p_days IS NULL OR p_days<1 OR p_days>366 THEN RAISE EXCEPTION 'Days must be between 1 and 366'; END IF;
  SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.business_date DESC),'[]'::jsonb)
  INTO v_result FROM private.daily_analytics_snapshots s
  WHERE s.business_date >= ((clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date-(p_days-1));
  RETURN v_result;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_recent_analytics_snapshots(p_days integer DEFAULT 30)
RETURNS jsonb LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $function$
  SELECT private.get_recent_analytics_snapshots(p_days);
$function$;

REVOKE ALL ON FUNCTION private.refresh_daily_analytics_snapshot(date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.get_recent_analytics_snapshots(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.get_recent_analytics_snapshots(integer) TO authenticated;
REVOKE ALL ON FUNCTION public.get_recent_analytics_snapshots(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_recent_analytics_snapshots(integer) TO authenticated;

DO $schedule$
DECLARE v_job_id bigint;
BEGIN
  SELECT jobid INTO v_job_id FROM cron.job WHERE jobname='yash-daily-analytics-snapshot-ist' LIMIT 1;
  IF v_job_id IS NOT NULL THEN PERFORM cron.unschedule(v_job_id); END IF;
  PERFORM cron.schedule('yash-daily-analytics-snapshot-ist','40 18 * * *','SELECT private.refresh_daily_analytics_snapshot();');
END;
$schedule$;