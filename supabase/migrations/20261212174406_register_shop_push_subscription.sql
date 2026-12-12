create or replace function public.register_shop_push_subscription(
  p_endpoint text,
  p_p256dh text,
  p_auth text,
  p_device_label text default null
)
returns boolean
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and p.role in ('super_admin', 'management')
  ) then
    raise exception 'Shop staff access required' using errcode = '42501';
  end if;

  if coalesce(length(p_endpoint), 0) < 20
     or coalesce(length(p_p256dh), 0) < 20
     or coalesce(length(p_auth), 0) < 10 then
    raise exception 'Incomplete browser push subscription' using errcode = '22023';
  end if;

  insert into public.push_subscriptions(user_id, endpoint, p256dh, auth, device_label, updated_at)
  values (auth.uid(), p_endpoint, p_p256dh, p_auth, left(p_device_label, 200), clock_timestamp())
  on conflict (endpoint) do update
    set user_id = excluded.user_id,
        p256dh = excluded.p256dh,
        auth = excluded.auth,
        device_label = excluded.device_label,
        updated_at = clock_timestamp();

  return true;
end;
$function$;

revoke all on function public.register_shop_push_subscription(text, text, text, text) from public, anon;
grant execute on function public.register_shop_push_subscription(text, text, text, text) to authenticated;
