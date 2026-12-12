alter function public.delete_shop_push_subscription_for_notification(text) set schema private;
alter function public.get_sale_notification_details(uuid) set schema private;
alter function public.get_shop_push_subscriptions_for_notification() set schema private;

revoke all on function private.delete_shop_push_subscription_for_notification(text) from public,anon;
revoke all on function private.get_sale_notification_details(uuid) from public,anon;
revoke all on function private.get_shop_push_subscriptions_for_notification() from public,anon;
grant execute on function private.delete_shop_push_subscription_for_notification(text) to authenticated;
grant execute on function private.get_sale_notification_details(uuid) to authenticated;
grant execute on function private.get_shop_push_subscriptions_for_notification() to authenticated;

create or replace function public.delete_shop_push_subscription_for_notification(p_endpoint text)
returns boolean
language sql
security invoker
set search_path to ''
as $function$
  select private.delete_shop_push_subscription_for_notification(p_endpoint);
$function$;

create or replace function public.get_sale_notification_details(p_sale_id uuid)
returns jsonb
language sql
security invoker
set search_path to ''
as $function$
  select private.get_sale_notification_details(p_sale_id);
$function$;

create or replace function public.get_shop_push_subscriptions_for_notification()
returns table(id uuid,endpoint text,p256dh text,auth text)
language sql
security invoker
set search_path to ''
as $function$
  select * from private.get_shop_push_subscriptions_for_notification();
$function$;

revoke all on function public.delete_shop_push_subscription_for_notification(text) from public,anon;
revoke all on function public.get_sale_notification_details(uuid) from public,anon;
revoke all on function public.get_shop_push_subscriptions_for_notification() from public,anon;
grant execute on function public.delete_shop_push_subscription_for_notification(text) to authenticated;
grant execute on function public.get_sale_notification_details(uuid) to authenticated;
grant execute on function public.get_shop_push_subscriptions_for_notification() to authenticated;