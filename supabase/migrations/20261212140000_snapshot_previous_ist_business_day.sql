CREATE OR REPLACE FUNCTION private.refresh_daily_analytics_snapshot(
  p_business_date date DEFAULT ((clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date - 1)
)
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