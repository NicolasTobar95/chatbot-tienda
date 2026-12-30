/**
 * Base de datos en memoria con la misma forma que el cliente de Supabase que usa la app.
 * Se reinicia al apagar el servidor.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Product } from "@/lib/schemas";
import { CATALOGO, PEDIDOS, REGLAS } from "./catalogo";

type Fila = Record<string, unknown>;
type Respuesta = { data: unknown; error: { message: string } | null };

const MAX_CHATS = 300;
const IVA = 0.19;
const ENVIO = 4990;
const ENVIO_GRATIS_DESDE = 100000;

const plano = (v: unknown) =>
  String(v ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

export function crearBaseDemo(): SupabaseClient {
  const tablas: Record<string, Fila[]> = {
    chat_sessions: [],
    chat_messages: [],
    user_preferences: [],
    escalations: [],
    business_rules: REGLAS.map((r) => ({ ...r })),
  };
  let id = 1;
  let reloj = 0;
  /** Hora siempre creciente, para que dos mensajes seguidos no queden empatados. */
  const ahora = () => new Date((reloj = Math.max(reloj + 1, Date.now()))).toISOString();
  const tabla = (nombre: string) => (tablas[nombre] ??= []);

  /** Quita los chats más antiguos para que la memoria no crezca sin límite. */
  const recortar = () => {
    const chats = tabla("chat_sessions");
    while (chats.length > MAX_CHATS) {
      const viejo = chats.shift()!;
      tablas.chat_messages = tabla("chat_messages").filter((m) => m.session_id !== viejo.session_id);
    }
  };

  const from = (nombre: string) => {
    const filtros: Array<(f: Fila) => boolean> = [];
    let accion: (() => Fila[]) | null = null;
    let orden: { campo: string; asc: boolean } | null = null;
    let tope = Infinity;
    let una = false;
    const elegidas = () => tabla(nombre).filter((f) => filtros.every((c) => c(f)));
    const ejecutar = (): Respuesta => {
      let filas = accion ? accion() : elegidas();
      if (orden) {
        const { campo, asc } = orden;
        filas = [...filas].sort((a, b) => (asc ? 1 : -1) * String(a[campo]).localeCompare(String(b[campo])));
      }
      filas = filas.slice(0, tope).map((f) => ({ ...f }));
      return { data: una ? (filas[0] ?? null) : filas, error: null };
    };
    const insertar = (valores: Fila | Fila[]) => {
      const nuevas = [valores].flat().map((v) => ({ id: id++, created_at: ahora(), updated_at: ahora(), ...v }));
      tabla(nombre).push(...nuevas);
      recortar();
      return nuevas;
    };
    const consulta = {
      select: () => consulta,
      insert: (v: Fila | Fila[]) => ((accion = () => insertar(v)), consulta),
      update: (v: Fila) => (
        (accion = () => {
          const filas = elegidas();
          filas.forEach((f) => Object.assign(f, v, { updated_at: ahora() }));
          return filas;
        }),
        consulta
      ),
      upsert: (v: Fila, o: { onConflict: string }) => (
        (accion = () => {
          const claves = o.onConflict.split(",");
          const previa = tabla(nombre).find((f) => claves.every((c) => f[c] === v[c]));
          return previa ? [Object.assign(previa, v)] : insertar(v);
        }),
        consulta
      ),
      eq: (campo: string, valor: unknown) => (filtros.push((f) => f[campo] === valor), consulta),
      lte: (campo: string, valor: string) => (filtros.push((f) => String(f[campo]) <= valor), consulta),
      // Solo lo usa la vigencia de las reglas, y las de la demo no vencen.
      or: () => consulta,
      order: (campo: string, o?: { ascending?: boolean }) => (
        (orden = { campo, asc: o?.ascending !== false }), consulta
      ),
      limit: (n: number) => ((tope = n), consulta),
      single: () => ((una = true), consulta),
      maybeSingle: () => ((una = true), consulta),
      then: (ok: (r: Respuesta) => unknown, mal?: (e: unknown) => unknown) =>
        Promise.resolve().then(ejecutar).then(ok, mal),
    };
    return consulta;
  };

  const chat = (sesion: unknown, equipo: unknown) =>
    tabla("chat_sessions").find((s) => s.session_id === sesion && s.device_id === equipo);
  const pedidos = (valor: unknown) => {
    const numero = Number(String(valor).replace(/\D/g, ""));
    return PEDIDOS.filter((p) => p.id === numero);
  };

  const funciones: Record<string, (a: Fila) => unknown> = {
    search_products: (a) => {
      const q = plano(a.search_query);
      const categoria = plano(a.search_categoria);
      const filas = CATALOGO.filter(
        (p) =>
          p.stock > 0 &&
          (!q || plano([p.nombre, p.categoria, p.descripcion, ...(p.especificaciones ?? [])].join(" ")).includes(q)) &&
          (!categoria || plano(p.categoria).includes(categoria)) &&
          (a.max_price == null || p.precio <= Number(a.max_price)) &&
          (a.min_stock == null || p.stock >= Number(a.min_stock)),
      );
      const comparar: Record<string, (x: Product, y: Product) => number> = {
        price_asc: (x, y) => x.precio - y.precio,
        price_desc: (x, y) => y.precio - x.precio,
      };
      return filas.sort(comparar[String(a.sort_by)] ?? ((x, y) => (y.rating ?? 0) - (x.rating ?? 0))).slice(0, 5);
    },
    get_product: (a) => CATALOGO.filter((p) => p.id === a.p_product_id),
    check_stock: (a) =>
      CATALOGO.filter((p) =>
        a.p_product_id != null ? p.id === a.p_product_id : plano(p.nombre).includes(plano(a.p_name)),
      ).map(({ id, nombre, categoria, stock }) => ({ id, nombre, categoria, stock })),
    compare_products: (a) => CATALOGO.filter((p) => (a.p_ids as number[]).includes(p.id)),
    get_order_status: (a) => pedidos(a.p_order_id),
    get_order_details: (a) => pedidos(a.p_order_id),
    search_store_policies: (a) => {
      const q = plano(a.p_query);
      const hallada = tabla("business_rules").filter((r) => q.includes(String(r.clave).slice(0, 5)));
      return hallada.length ? hallada : tabla("business_rules");
    },
    get_customer_context: (a) => ({
      recent_orders: [],
      preferences: tabla("user_preferences")
        .filter((p) => p.device_id === a.p_device_id)
        .map(({ clave, valor }) => ({ clave, valor })),
    }),
    calculate_quote: (a) => {
      const items = (a.p_items as Array<{ product_id: number; qty: number }>).flatMap(({ product_id, qty }) => {
        const p = CATALOGO.find((x) => x.id === product_id);
        return p ? [{ product_id, nombre: p.nombre, qty, unit_price: p.precio, line_total: p.precio * qty }] : [];
      });
      const total = items.reduce((n, i) => n + i.line_total, 0);
      // Los precios del catálogo ya incluyen IVA: aquí solo se desglosa.
      const subtotal = Math.round(total / (1 + IVA));
      const shipping = total === 0 || total >= ENVIO_GRATIS_DESDE ? 0 : ENVIO;
      return { items, subtotal, tax: total - subtotal, shipping, total: total + shipping };
    },
    append_message: (a) => {
      const sesion = tabla("chat_sessions").find((s) => s.session_id === a.p_session_id);
      if (sesion) sesion.updated_at = ahora();
      const fila = {
        id: id++,
        session_id: a.p_session_id,
        role: a.p_role,
        content: a.p_content,
        tokens: a.p_tokens,
        created_at: ahora(),
      };
      tabla("chat_messages").push(fila);
      return fila;
    },
    list_user_sessions: (a) =>
      tabla("chat_sessions")
        .filter((s) => s.device_id === a.p_device_id && !s.archived_at)
        .sort((x, y) => String(y.updated_at).localeCompare(String(x.updated_at)))
        .map((s) => ({ session_id: s.session_id, title: s.title, updated_at: s.updated_at, pinned_at: s.pinned_at ?? null })),
    rename_session: (a) => {
      const s = chat(a.p_session_id, a.p_device_id);
      if (s) s.title = a.p_title;
      return Boolean(s);
    },
    set_session_pinned: (a) => {
      const s = chat(a.p_session_id, a.p_device_id);
      if (s) s.pinned_at = a.p_pinned ? ahora() : null;
      return Boolean(s);
    },
    archive_old_chat_sessions: () => 0,
  };

  const rpc = async (nombre: string, args: Fila = {}): Promise<Respuesta> => {
    const f = funciones[nombre];
    return f
      ? { data: structuredClone(f(args)), error: null }
      : { data: null, error: { message: `La demo no tiene la función ${nombre}` } };
  };

  return { from, rpc } as unknown as SupabaseClient;
}
