CREATE OR REPLACE FUNCTION private.adjust_total_profit_by_percent(p_percent numeric)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_current numeric(14,2);
  v_delta numeric(14,2);
  v_new_total numeric(14,2);
  v_id uuid := gen_random_uuid();
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id=(SELECT auth.uid()) AND role='super_admin'
  ) THEN
    RAISE EXCEPTION 'Only Super Admin can adjust total profit';
  END IF;
  IF p_percent IS NULL OR p_percent < -100 OR p_percent > 1000 THEN
    RAISE EXCEPTION 'Percentage must be between -100 and 1000';
  END IF;
  SELECT COALESCE(sum(amount),0)::numeric(14,2)
  INTO v_current FROM private.profit_ledger;
  v_delta := round(v_current*p_percent/100,2);
  v_new_total := round(v_current+v_delta,2);
  IF v_delta <> 0 THEN
    INSERT INTO private.profit_ledger(event_key,event_type,amount,note,actor_id)
    VALUES('manual-percent-adjustment:'||v_id::text,'manual_adjustment',v_delta,
      'One-time total profit adjustment of '||p_percent::text||'%',(SELECT auth.uid()));
  END IF;
  INSERT INTO public.audit_logs(actor_id,action,entity_type,details)
  VALUES((SELECT auth.uid()),'total_profit_percentage_adjusted','profit_ledger',
    jsonb_build_object('previous_total',v_current,'percentage',p_percent,
      'adjustment',v_delta,'new_total',v_new_total));
  RETURN jsonb_build_object('previous_total',v_current,'percentage',p_percent,
    'adjustment',v_delta,'total_profit',v_new_total);
END;
$function$;

CREATE OR REPLACE FUNCTION public.adjust_total_profit_by_percent(p_percent numeric)
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT private.adjust_total_profit_by_percent(p_percent);
$function$;

REVOKE ALL ON FUNCTION private.adjust_total_profit_by_percent(numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.adjust_total_profit_by_percent(numeric) TO authenticated;
REVOKE ALL ON FUNCTION public.adjust_total_profit_by_percent(numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.adjust_total_profit_by_percent(numeric) TO authenticated;
