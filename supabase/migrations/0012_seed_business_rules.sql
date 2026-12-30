-- Migration: 0012_seed_business_rules
-- Change:    demo store policies so search_store_policies returns real content.
-- Task:      Fase 3 follow-up — store policies for a PC-components shop (demo).
--
-- Idempotent: ON CONFLICT (clave) DO UPDATE so re-running is safe.

INSERT INTO public.business_rules (clave, valor_json, descripcion, vigente_desde, active)
VALUES
  (
    'devoluciones',
    jsonb_build_object(
      'dias', 10,
      'estado', 'sin uso',
      'caja_original', true,
      'reembolso', 'mismo medio de pago'
    ),
    'Aceptamos devoluciones dentro de los 10 días hábiles de recibido el producto, siempre que esté sin uso y en su caja original. El reembolso se hace al mismo medio de pago.',
    '2026-01-01',
    true
  ),
  (
    'garantia',
    jsonb_build_object(
      'min_meses', 12,
      'max_meses', 36,
      'excluye', 'daño físico por mal uso'
    ),
    'Todos los componentes incluyen garantía mínima de 12 meses del fabricante; algunas marcas ofrecen 24 o 36 meses. La garantía no cubre daño físico por mal uso.',
    '2026-01-01',
    true
  ),
  (
    'envios',
    jsonb_build_object(
      'gratis_monto', 50000,
      'costo_plano', 5000,
      'cobertura', 'todo el país',
      'dias_estimados', jsonb_build_array(3, 7)
    ),
    'Hacemos envíos a todo el país. Envío gratis en compras superiores a $50.000; para el resto el costo es $5.000 plano. Entrega estimada en 3 a 7 días hábiles.',
    '2026-01-01',
    true
  ),
  (
    'formas_pago',
    jsonb_build_object(
      'medios', jsonb_build_array('transferencia', 'tarjeta', 'mercado_pago'),
      'cuotas_sin_interes', 12
    ),
    'Aceptamos transferencia bancaria, tarjeta de crédito y débito, y Mercado Pago. Hasta 12 cuotas sin interés con tarjetas de crédito seleccionadas.',
    '2026-01-01',
    true
  ),
  (
    'armado_ensamblaje',
    jsonb_build_object(
      'servicio', 'armado de pc',
      'adicional', true
    ),
    'Ofrecemos servicio de armado y prueba de tu PC a pedido, con un cargo adicional. Consultá disponibilidad y tiempos.',
    '2026-01-01',
    true
  ),
  (
    'soporte_tecnico',
    jsonb_build_object(
      'canales', jsonb_build_array('email', 'whatsapp'),
      'alcance', 'post-venta'
    ),
    'Soporte técnico post-venta por email y WhatsApp: te ayudamos con compatibilidad de piezas y diagnóstico.',
    '2026-01-01',
    true
  ),
  (
    'disponibilidad_stock',
    jsonb_build_object(
      'tiempo_real', true
    ),
    'El stock que mostramos es en tiempo real desde nuestra base de datos. Si un producto está agotado, podés pedir nota de reposición.',
    '2026-01-01',
    true
  )
ON CONFLICT (clave) DO UPDATE SET
  valor_json    = EXCLUDED.valor_json,
  descripcion   = EXCLUDED.descripcion,
  vigente_desde = EXCLUDED.vigente_desde,
  active        = EXCLUDED.active;
