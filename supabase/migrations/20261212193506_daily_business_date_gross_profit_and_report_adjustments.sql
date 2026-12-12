CREATE OR REPLACE FUNCTION private.get_gross_profit_display()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $function$
DECLARE
  v_actual numeric(14,2);
  v_percent numeric(5,2);
  v_business_date date := (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date;
BEGIN
  IF (SELECT auth.uid()) IS NULL OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid())) THEN
    RAISE EXCEPTION 'Not authorized' USING ERRCODE='42501';
  END IF;
  SELECT COALESCE(SUM(pl.amount),0)::numeric(14,2) INTO v_actual
  FROM private.profit_ledger pl JOIN public.sales s ON s.id=pl.sale_id
  WHERE pl.event_type IN ('sale_profit','sale_reversal')
    AND (s.created_at AT TIME ZONE 'Asia/Kolkata')::date=v_business_date;
  SELECT COALESCE(display_adjustment_percent,0) INTO v_percent FROM public.profit_settings WHERE id=true;
  v_percent := COALESCE(v_percent,0);
  RETURN jsonb_build_object('business_date',v_business_date,'actual_gross_profit',v_actual,
    'adjustment_percent',v_percent,'adjusted_gross_profit',round(v_actual*(1+v_percent/100),2));
END;
$function$;

CREATE OR REPLACE FUNCTION private.get_business_report(p_start_date date, p_end_date date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO ''
AS $function$
DECLARE result jsonb; v_percent numeric(5,2);
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=(SELECT auth.uid()))
     OR p_start_date IS NULL OR p_end_date IS NULL OR p_end_date<p_start_date OR p_end_date-p_start_date>3660 THEN
    RAISE EXCEPTION 'Invalid report range';
  END IF;
  SELECT COALESCE(display_adjustment_percent,0) INTO v_percent FROM public.profit_settings WHERE id=true;
  v_percent := COALESCE(v_percent,0);
  WITH line_totals AS (
    SELECT i.sale_id,COALESCE(sum(i.quantity),0)::bigint AS units FROM public.sale_items i GROUP BY i.sale_id
  ), sale_rows AS (
    SELECT s.id,s.created_at,s.total_amount,s.total_cost,COALESCE(lt.units,0) AS units
    FROM public.sales s LEFT JOIN line_totals lt ON lt.sale_id=s.id
    WHERE s.status='completed' AND (s.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN p_start_date AND p_end_date
  ), daily AS (
    SELECT (s.created_at AT TIME ZONE 'Asia/Kolkata')::date AS sale_day,sum(s.total_amount) AS day_sales,
      sum(s.total_cost) AS day_cost,count(*) AS transactions,sum(s.units) AS units
    FROM sale_rows s GROUP BY 1
  ), prods AS (
    SELECT p.id,p.name,sum(i.quantity) AS units,sum(i.line_total) AS sales,sum(i.line_total-i.line_cost) AS profit
    FROM public.sale_items i JOIN public.sales s ON s.id=i.sale_id JOIN public.products p ON p.id=i.product_id
    WHERE s.status='completed' AND (s.created_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN p_start_date AND p_end_date
    GROUP BY p.id,p.name
  ), hourly AS (
    SELECT extract(hour FROM s.created_at AT TIME ZONE 'Asia/Kolkata')::integer AS sale_hour,
      sum(s.total_amount) AS hour_sales,sum(s.units) AS units FROM sale_rows s GROUP BY 1
  ), expense_total AS (
    SELECT COALESCE(sum(amount),0) AS amount FROM public.expenses WHERE expense_date BETWEEN p_start_date AND p_end_date
  )
  SELECT jsonb_build_object(
    'start_date',p_start_date,'end_date',p_end_date,'adjustment_percent',v_percent,
    'sales',COALESCE((SELECT sum(day_sales) FROM daily),0),
    'cost_of_goods_sold',COALESCE((SELECT sum(day_cost) FROM daily),0),
    'actual_gross_profit',COALESCE((SELECT sum(day_sales-day_cost) FROM daily),0),
    'gross_profit',COALESCE((SELECT sum(round((day_sales-day_cost)*(1+v_percent/100),2)) FROM daily),0),
    'expenses',(SELECT amount FROM expense_total),
    'transactions',COALESCE((SELECT sum(transactions) FROM daily),0),
    'units',COALESCE((SELECT sum(units) FROM daily),0),
    'daily',COALESCE((SELECT jsonb_agg(jsonb_build_object('date',sale_day,'sales',day_sales,'units',units,
      'transactions',transactions,'actual_gross_profit',day_sales-day_cost,
      'gross_profit',round((day_sales-day_cost)*(1+v_percent/100),2)) ORDER BY sale_day) FROM daily),'[]'::jsonb),
    'products',COALESCE((SELECT jsonb_agg(jsonb_build_object('product_id',id,'name',name,'units',units,'sales',sales,'profit',profit) ORDER BY sales DESC) FROM prods),'[]'::jsonb),
    'hourly',COALESCE((SELECT jsonb_agg(jsonb_build_object('hour',sale_hour,'sales',hour_sales,'units',units) ORDER BY sale_hour) FROM hourly),'[]'::jsonb)
  ) INTO result;
  RETURN result;
END;
$function$;
REVOKE ALL ON FUNCTION private.get_gross_profit_display() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION private.get_gross_profit_display() TO authenticated;
REVOKE ALL ON FUNCTION private.get_business_report(date,date) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION private.get_business_report(date,date) TO authenticated;
