-- ============================================================================
-- Migration: 20261230000000_quote_iva_chile_and_customer_history
-- Cambios:
--   1. calculate_quote usa las reglas de la tienda en Chile (igual que la demo,
--      src/demo/base.ts): precios con IVA incluido de 19 % y envío de $4.990,
--      gratis desde $100.000.
--   2. La política de envíos dice los mismos montos que cobra la cotización.
--   3. get_customer_context encuentra los pedidos del dispositivo. Antes
--      comparaba orders.session_id con el device_id, y nunca coincidían.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. calculate_quote: total con IVA incluido; subtotal y tax solo lo desglosan.
--    Los productos que no existen se omiten. Sin productos, todo queda en 0.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.calculate_quote(p_items jsonb)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  WITH priced AS (
    SELECT
      t.orden,
      p.id AS product_id,
      p.nombre,
      p.precio,
      COALESCE((t.item->>'qty')::int, 1) AS qty,
      p.precio * COALESCE((t.item->>'qty')::int, 1) AS line_total
    FROM jsonb_array_elements(p_items) WITH ORDINALITY AS t(item, orden)
    JOIN public.products p ON p.id = (t.item->>'product_id')::bigint
  ),
  suma AS (
    SELECT COALESCE(SUM(line_total), 0) AS productos FROM priced
  ),
  totales AS (
    SELECT
      productos,
      ROUND(productos / 1.19) AS subtotal,
      CASE WHEN productos = 0 OR productos >= 100000 THEN 0 ELSE 4990 END AS envio
    FROM suma
  )
  SELECT jsonb_build_object(
    'items', COALESCE(
      (SELECT jsonb_agg(jsonb_build_object(
        'product_id', product_id,
        'nombre', nombre,
        'qty', qty,
        'unit_price', precio,
        'line_total', line_total
      ) ORDER BY orden) FROM priced), '[]'::jsonb),
    'subtotal', subtotal,
    'tax', productos - subtotal,
    'shipping', envio,
    'total', productos + envio
  )
  FROM totales
$function$;

REVOKE EXECUTE ON FUNCTION public.calculate_quote(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.calculate_quote(jsonb) TO service_role;

-- ----------------------------------------------------------------------------
-- 2. Política de envíos con los mismos montos
-- ----------------------------------------------------------------------------
UPDATE public.business_rules
SET valor_json = valor_json || jsonb_build_object('gratis_monto', 100000, 'costo_plano', 4990),
    descripcion = 'Hacemos envíos a todo el país. Envío gratis en compras desde $100.000; para el resto el costo es $4.990. Entrega estimada en 3 a 7 días hábiles.'
WHERE clave = 'envios';

-- ----------------------------------------------------------------------------
-- 3. get_customer_context: los 5 últimos pedidos de las conversaciones del
--    dispositivo, y sus preferencias. El device_id lo agrega el servidor.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_customer_context(p_device_id text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $function$
  SELECT jsonb_build_object(
    'recent_orders', COALESCE(
      (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.created_at DESC)
       FROM (
         SELECT o.id, o.session_id, o.items_jsonb, o.total, o.estado, o.created_at
         FROM public.orders o
         JOIN public.chat_sessions s ON s.session_id = o.session_id
         WHERE s.device_id = p_device_id
         ORDER BY o.created_at DESC
         LIMIT 5
       ) r), '[]'::jsonb),
    'preferences', COALESCE(
      (SELECT jsonb_agg(jsonb_build_object('clave', up.clave, 'valor', up.valor))
       FROM public.user_preferences up
       WHERE up.device_id = p_device_id), '[]'::jsonb)
  )
$function$;

REVOKE EXECUTE ON FUNCTION public.get_customer_context(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_customer_context(text) TO service_role;

-- Textos de las políticas en español neutro, y la moneda correcta en los comentarios.
UPDATE public.business_rules
SET descripcion = replace(replace(descripcion,
      'Consultá disponibilidad', 'Consulta disponibilidad'),
      'podés pedir', 'puedes pedir')
WHERE clave IN ('armado_ensamblaje', 'disponibilidad_stock');

COMMENT ON COLUMN public.products.precio IS 'Price in CLP, 2 decimals, non-negative.';
COMMENT ON COLUMN public.orders.total IS 'Order total in CLP, non-negative.';
