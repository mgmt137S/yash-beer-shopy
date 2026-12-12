do $block$
declare
  v_count integer;
begin
  if exists (
    select 1 from public.products
    where barcode in ('8906018940142','8902246001341','8902246000023')
  ) then
    raise exception 'One of the requested catalogue barcodes is already assigned to another product; aborting safely.';
  end if;

  update public.products
  set barcode='8906018940142', barcode_is_placeholder=false, updated_at=clock_timestamp()
  where name='Carlsberg 500ml' and barcode='8905002542027';

  get diagnostics v_count = row_count;
  if v_count <> 1 then raise exception 'Expected exactly one Carlsberg 500ml record; updated %.',v_count; end if;

  update public.products
  set barcode='8902246001341', barcode_is_placeholder=false, updated_at=clock_timestamp()
  where name='Haywards 2000 500ml' and barcode='0000000000' and barcode_is_placeholder=true;

  get diagnostics v_count = row_count;
  if v_count <> 1 then raise exception 'Expected exactly one Haywards 2000 500ml placeholder; updated %.',v_count; end if;

  update public.products
  set barcode='8902246000023', barcode_is_placeholder=false, updated_at=clock_timestamp()
  where name='Haywards 5000 500ml' and barcode='2222222222' and barcode_is_placeholder=true;

  get diagnostics v_count = row_count;
  if v_count <> 1 then raise exception 'Expected exactly one Haywards 5000 500ml placeholder; updated %.',v_count; end if;
end
$block$;