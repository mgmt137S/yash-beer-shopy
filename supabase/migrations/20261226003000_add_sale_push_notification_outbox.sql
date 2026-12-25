create table if not exists private.push_notification_outbox (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid not null references public.sales(id) on delete cascade,
  created_at timestamptz not null default clock_timestamp(),
  status text not null default 'pending' check (status in ('pending','processing','sent','partial','failed')),
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz not null default clock_timestamp(),
  locked_at timestamptz,
  last_attempt_at timestamptz,
  sent_count integer not null default 0,
  failed_count integer not null default 0,
  last_error text,
  delivered_at timestamptz,
  unique (sale_id)
);

create index if not exists push_notification_outbox_pending_idx
  on private.push_notification_outbox (next_attempt_at, created_at)
  where status in ('pending','processing','partial','failed');

alter table private.push_notification_outbox enable row level security;

create or replace function private.enqueue_sale_push_notification()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if new.status='completed' and (tg_op='INSERT' or old.status is distinct from new.status) then
    insert into private.push_notification_outbox(sale_id)
    values(new.id)
    on conflict(sale_id) do nothing;
  end if;
  return new;
end;
$function$;

drop trigger if exists enqueue_sale_push_notification on public.sales;
create trigger enqueue_sale_push_notification
after insert or update of status on public.sales
for each row
execute function private.enqueue_sale_push_notification();

revoke all on table private.push_notification_outbox from public, anon, authenticated;
grant select, insert, update, delete on table private.push_notification_outbox to postgres, service_role;
