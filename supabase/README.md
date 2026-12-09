# Supabase database notes

The connected Supabase project is the source of truth for the live YASH BEER SHOP application. The repository contains the tracked migration history under `supabase/migrations`; review migrations before applying them to any environment.

The live project has already been initialized and contains the core schema plus subsequent security, reporting, stock, scanner, offline-queue and reset migrations. Do not reset or recreate the live database from a partial schema export.

## Production safety
- Keep the two existing shop login accounts and their database role profiles.
- Never put a Supabase service-role or secret key in frontend code.
- Keep public-schema row-level security and role-aware policies enabled.
- Keep internal ledger tables and privileged routines in the non-exposed `private` schema.
- Use reviewed migrations for schema changes and verify them with database checks after applying.

## Data reset
The production database includes a Super Admin-only business-data reset routine. It clears transactional and stock activity while preserving account access and operational settings. Product catalogue removal is a separate operation and should only be performed intentionally by an authorized administrator.
