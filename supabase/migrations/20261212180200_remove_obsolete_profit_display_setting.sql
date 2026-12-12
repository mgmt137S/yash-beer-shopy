drop function if exists public.get_gross_profit_display();
drop function if exists public.set_gross_profit_display_adjustment(numeric);
drop function if exists private.get_gross_profit_display();
drop function if exists private.set_gross_profit_display_adjustment(numeric);
alter table public.profit_settings drop column if exists display_adjustment_percent;
