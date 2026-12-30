-- ============================================================================
-- Migration: 0016_device_id_preferences
-- Change:    phase5-persistent-customer-memory
-- Task:      Phase 5 — persistent customer memory keyed by a STABLE browser
--            identity (`device_id`), not the rotating `session_id`.
--
-- Identity decision (plan 7.0): there is no registration. The client mints a
-- UUID on first visit, stores it in localStorage, and sends it as
-- `device_id` on every request. Preferences are keyed by `device_id` so the
-- bot can recall them in later sessions on the same browser.
--
-- Column choices:
--   - `device_id` (text, nullable) is the new owner key for preferences.
--   - `session_id` is kept NULLABLE + LEGACY. Rows from prior phases that
--     used `session_id` are backfilled into `device_id` so existing
--     preferences remain retrievable during the transition.
--   - The unique constraint moves from (session_id, clave) to
--     (device_id, clave): last-writer-wins per device.
-- ============================================================================

-- 1. Add the stable-identity column.
ALTER TABLE public.user_preferences
    ADD COLUMN IF NOT EXISTS device_id text NULL;

-- 2. Backfill legacy rows so already-saved preferences survive the migration
--    (the legacy identity WAS the session_id). New writes always set a
--    non-null device_id, so this is a one-time safety net.
UPDATE public.user_preferences
    SET device_id = session_id
    WHERE device_id IS NULL;

-- 3. Replace the legacy session-scoped uniqueness with a device-scoped one.
ALTER TABLE public.user_preferences
    DROP CONSTRAINT IF EXISTS user_preferences_session_clave_unique;

ALTER TABLE public.user_preferences
    ADD CONSTRAINT user_preferences_device_clave_unique
    UNIQUE (device_id, clave);

-- 4. Index for fast device-scoped reads (used by loadUserPreferences and the
--    get_customer_context RPC).
CREATE INDEX IF NOT EXISTS user_preferences_device_id_idx
    ON public.user_preferences (device_id);

-- 5. get_customer_context: read preferences by `device_id` (the new key).
--    Orders remain keyed by `session_id` (legacy); this keeps the RPC's
--    order subquery unchanged while making the preferences subquery reflect
--    the Phase 5 identity model.
CREATE OR REPLACE FUNCTION public.get_customer_context(p_device_id text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT jsonb_build_object(
    'recent_orders', COALESCE(
      (SELECT jsonb_agg(jsonb_build_object(
        'id', o.id,
        'session_id', o.session_id,
        'items_jsonb', o.items_jsonb,
        'total', o.total,
        'estado', o.estado,
        'created_at', o.created_at
      ) ORDER BY o.created_at DESC)
      FROM public.orders o
      WHERE o.session_id = p_device_id
      LIMIT 5), '[]'::jsonb),
    'preferences', COALESCE(
      (SELECT jsonb_agg(jsonb_build_object('clave', up.clave, 'valor', up.valor))
      FROM public.user_preferences up
      WHERE up.device_id = p_device_id), '[]'::jsonb)
  )
$function$;

REVOKE EXECUTE ON FUNCTION public.get_customer_context(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_customer_context(text) TO service_role;
