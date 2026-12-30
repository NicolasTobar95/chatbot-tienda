/**
 * POST /api/cart — fast-path client-side cart mutations.
 *
 * The "Añadir al carrito" / "Quitar" / "Vaciar" buttons in the products and
 * cart panels must work FAST without an LLM round-trip. This thin boundary
 * reads and mutates the per-conversation cart (`conversation_state.state.cart`)
 * directly and returns the resulting array so the client can refresh the
 * CartPanel immediately.
 *
 * Request body:
 *   { session_id: string, device_id?: string, action: "add"|"increment"|
 *     "remove"|"clear"|"set_quantity", product_id?: number, cantidad?: number }
 *
 * Action semantics:
 *   - "add"          — IDEMPOTENT: the client "Añadir al carrito" button adds the
 *                      product as ONE line only if it is not already in the cart.
 *                      If it is already present, the cart is returned UNCHANGED
 *                      (no duplicate, no quantity bump). Quantity changes belong
 *                      to the steppers, not to this button.
 *   - "increment"    — bumps an existing line's `cantidad` by one (used by the
 *                      "+" stepper). If the product is missing, it is appended
 *                      with `cantidad: qty`.
 *
 * Security (ownership) — same pattern as `GET /api/messages`:
 *   - the session row's `device_id` matches the request `device_id`, OR
 *   - the requested `session_id` equals the `chat_session_id` cookie.
 * Any other case returns `{ cart: [] }` so a cross-device mutation never
 * leaks or corrupts another device's cart.
 *
 * Response shape: { cart: CartItem[] }
 */

import type { APIRoute } from "astro";
import { getServerSupabase } from "@/lib/supabase";
import {
  loadState,
  saveState,
  type StateSupabaseLike,
} from "@/lib/conversation-state";
import { getProduct } from "@/lib/products";
import { normalizeCart } from "@/lib/schemas";

export const prerender = false;

function jsonResponse(body: unknown, init: ResponseInit): Response {
  return new Response(JSON.stringify(body), {
    ...init,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...init.headers,
    },
  });
}

interface CartActionBody {
  session_id?: string;
  device_id?: string;
  action?: "add" | "increment" | "remove" | "clear" | "set_quantity";
  product_id?: number;
  cantidad?: number;
}

export const POST: APIRoute = async (ctx) => {
  const { request, cookies } = ctx;

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return jsonResponse({ cart: [] }, { status: 200 });
  }
  const body = (raw ?? {}) as CartActionBody;
  const sessionId = body.session_id ?? "";
  const deviceId = body.device_id ?? "";
  const action = body.action;

  // No session → nothing to mutate. Return an empty cart.
  if (!sessionId) {
    return jsonResponse({ cart: [] }, { status: 200 });
  }

  const supabase = getServerSupabase() as unknown as StateSupabaseLike &
    Parameters<typeof getProduct>[0];

  try {
    // Ownership probe: does this session belong to this device (or is it
    // the browser's own current session cookie)?
    const probe = await supabase
      .from("chat_sessions")
      .select("device_id")
      .eq("session_id", sessionId)
      .maybeSingle();
    const row = (probe?.data ?? null) as { device_id?: string | null } | null;
    const cookieSessionId = cookies.get("chat_session_id")?.value;
    const allowed =
      row?.device_id === deviceId || sessionId === cookieSessionId;

    if (!allowed) {
      // Not the owner — never mutate (and never leak) another device's cart.
      return jsonResponse({ cart: [] }, { status: 200 });
    }

    const state = await loadState(
      supabase as unknown as StateSupabaseLike,
      sessionId,
    );
    // Normalize the persisted cart BEFORE any mutation so legacy rows missing
    // `cantidad` are repaired to a safe `cantidad: 1` on read and never
    // surface an `undefined` quantity to the client.
    let cart = normalizeCart(state?.state.cart ?? []);

    if (action === "add" && body.product_id) {
      // IDEMPOTENT client-button path: "Añadir al carrito" adds the product as
      // ONE line only when it is not already present. If it already is in the
      // cart, return the cart UNCHANGED — the button must NEVER increment an
      // existing quantity (that is the "+" stepper's job via `increment`).
      const existing = cart.find(
        (item) => item.product_id === body.product_id,
      );
      if (!existing) {
        const product = await getProduct(
          supabase as unknown as Parameters<typeof getProduct>[0],
          { product_id: body.product_id },
        );
        if (product) {
          cart = [
            ...cart,
            {
              product_id: product.id,
              nombre: product.nombre,
              categoria: product.categoria,
              precio: product.precio,
              cantidad: 1,
              imagen_url: product.imagen_url ?? null,
            },
          ];
        }
      }
    } else if (action === "increment" && body.product_id) {
      // Stepper "+": bump an existing line's `cantidad` by `qty` (default 1).
      // If the product is not present, append it with that quantity.
      const qty =
        body.cantidad !== undefined &&
        Number.isInteger(body.cantidad) &&
        body.cantidad >= 1
          ? body.cantidad
          : 1;
      const existing = cart.find(
        (item) => item.product_id === body.product_id,
      );
      if (existing) {
        cart = cart.map((item) =>
          item.product_id === body.product_id
            ? { ...item, cantidad: item.cantidad + qty }
            : item,
        );
      } else {
        const product = await getProduct(
          supabase as unknown as Parameters<typeof getProduct>[0],
          { product_id: body.product_id },
        );
        if (product) {
          cart = [
            ...cart,
            {
              product_id: product.id,
              nombre: product.nombre,
              categoria: product.categoria,
              precio: product.precio,
              cantidad: qty,
              imagen_url: product.imagen_url ?? null,
            },
          ];
        }
      }
    } else if (action === "set_quantity" && body.product_id) {
      const target =
        body.cantidad !== undefined &&
        Number.isInteger(body.cantidad) &&
        body.cantidad >= 1
          ? body.cantidad
          : null;
      if (target === null || target <= 0) {
        cart = cart.filter((item) => item.product_id !== body.product_id);
      } else {
        cart = cart.map((item) =>
          item.product_id === body.product_id
            ? { ...item, cantidad: target }
            : item,
        );
      }
    } else if (action === "remove" && body.product_id) {
      cart = cart.filter((item) => item.product_id !== body.product_id);
    } else if (action === "clear") {
      cart = [];
    }

    // Persist keeping every other state field intact. Best-effort: a DB
    // failure still returns the computed cart so the client stays responsive.
    await saveState(
      supabase as unknown as StateSupabaseLike,
      sessionId,
      {
        intent: undefined,
        state: { ...state.state, cart },
        stage: undefined,
      },
    );

    return jsonResponse({ cart }, { status: 200 });
  } catch (err) {
    console.error("[api/cart] failed:", err);
    return jsonResponse({ cart: [] }, { status: 200 });
  }
};