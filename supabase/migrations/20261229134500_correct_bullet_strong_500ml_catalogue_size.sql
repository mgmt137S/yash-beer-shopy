-- Correct the second catalogue row whose explicit product name says 500ml
-- while the stored size was inherited from the old hard-coded 650ml default.
-- This metadata-only correction does not touch stock or sales.
UPDATE public.products
SET size_ml=500,
    brand='Bullet strong',
    updated_at=clock_timestamp()
WHERE id='c63f3604-cc05-489e-9895-3be0242de20a'
  AND lower(name)='bullet strong 500ml'
  AND size_ml=650;