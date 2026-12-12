alter function public.register_shop_push_subscription(text, text, text, text) set schema private;

revoke all on function private.register_shop_push_subscription(text, text, text, text) from public, anon;
grant execute on function private.register_shop_push_subscription(text, text, text, text) to authenticated;

create or replace function public.register_shop_push_subscription(
  p_endpoint text,
  p_p256dh text,
  p_auth text,
  p_device_label text default null
)
returns boolean
language sql
security invoker
set search_path to ''
as $function$
  select private.register_shop_push_subscription(p_endpoint, p_p256dh, p_auth, p_device_label);
$function$;

revoke all on function public.register_shop_push_subscription(text, text, text, text) from public, anon;
grant execute on function public.register_shop_push_subscription(text, text, text, text) to authenticated;
