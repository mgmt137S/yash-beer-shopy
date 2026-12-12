ALTER FUNCTION public.get_dashboard_summary() SET SCHEMA private;
ALTER FUNCTION public.set_product_active(uuid, boolean) SET SCHEMA private;

REVOKE ALL ON FUNCTION private.get_dashboard_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.get_dashboard_summary() TO authenticated;
REVOKE ALL ON FUNCTION private.set_product_active(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.set_product_active(uuid, boolean) TO authenticated;

CREATE OR REPLACE FUNCTION public.get_dashboard_summary()
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT private.get_dashboard_summary();
$function$;

CREATE OR REPLACE FUNCTION public.set_product_active(p_product_id uuid, p_is_active boolean)
RETURNS jsonb
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT private.set_product_active(p_product_id, p_is_active);
$function$;

REVOKE ALL ON FUNCTION public.get_dashboard_summary() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_dashboard_summary() TO authenticated;
REVOKE ALL ON FUNCTION public.set_product_active(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_product_active(uuid, boolean) TO authenticated;