alter table public.scanner_settings alter column duplicate_prevention_enabled set default false;
update public.scanner_settings set duplicate_prevention_enabled=false where id=true;