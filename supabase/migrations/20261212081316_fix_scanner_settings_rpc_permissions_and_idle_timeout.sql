REVOKE ALL PRIVILEGES ON FUNCTION public.update_scanner_settings(
  boolean, boolean, boolean, boolean, boolean, text, text, text,
  integer, integer, integer, boolean, integer, integer, integer
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_scanner_settings(
  boolean, boolean, boolean, boolean, boolean, text, text, text,
  integer, integer, integer, boolean, integer, integer, integer
) TO authenticated;

REVOKE ALL PRIVILEGES ON FUNCTION private.update_scanner_settings_v2(
  boolean, boolean, boolean, boolean, boolean, text, text, text,
  integer, integer, integer, boolean, integer, integer, integer
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.update_scanner_settings_v2(
  boolean, boolean, boolean, boolean, boolean, text, text, text,
  integer, integer, integer, boolean, integer, integer, integer
) TO authenticated;

UPDATE public.scanner_settings
SET completion_timeout_ms = 350,
    updated_at = clock_timestamp()
WHERE id = true AND completion_timeout_ms < 350;
