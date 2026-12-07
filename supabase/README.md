# Supabase database notes

The linked Supabase project already contained the core YASH BEER SHOP schema before this frontend was started. The project was inspected before any changes; the existing product and inventory records were preserved.

The following additional migrations were applied to the connected project and should be tracked here as the project evolves:

- `20261207062942_yash_beer_shop_app_foundation` — scanner settings/events, expense RPC, scanner settings RPC, scanner diagnostic RPC.
- `20261207063157_tighten_auth_and_idempotent_sales` — restricts new accounts to the two approved shop email addresses and makes barcode sale idempotency race-safe.
- `20261207063313_add_aggregated_business_reports` — database-side date-range reports using Asia/Kolkata business dates.
- `20261207063343_admin_catalogue_controls_and_setup_validation` — super-admin product price/barcode/threshold editing and stricter one-time opening-stock validation.
- `20261207063410_clean_redundant_scanner_and_catalogue_policies` and `20261207063456_remove_redundant_scanner_settings_policy` — removes redundant RLS policies.
- `20261207063515_add_admin_system_health_metrics` — admin-only database and Storage usage metrics.

Important: these migrations were applied to the already-existing connected Supabase project. The original core schema migration is not reconstructed in this repository yet. Do not reset or recreate the database from this folder. Use the connected project as the source of truth until a complete baseline migration is exported and reviewed.
