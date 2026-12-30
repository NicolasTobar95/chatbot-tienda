/**
 * Shared Zod schemas — single source of truth for request/response shapes
 * used by both the Astro API route (`src/pages/api/chat.ts`) and the React
 * chat shell (`src/components/ChatShell.tsx`).
 *
 * Every schema in this file is consumed by both layers. Changing any schema
 * here propagates through `z.infer<typeof X>` to every call site, which is
 * the whole point — no parallel TS interfaces are allowed in the codebase.
 *
 * Zod version note
 * ----------------
 * This project uses Zod 4.x. The v4 string-format API uses top-level
 * `z.iso.date()` / `z.iso.datetime()` / `z.uuid()` instead of the v3 chained
 * `z.string().date()` / `.datetime()` / `.uuid()` form. We follow the v4 API
 * because that's what `pnpm install` resolves to.
 *
 * jsonb columns (`valor_json`, `messages_jsonb`, `items_jsonb`) are typed as
 * `z.unknown()` — they're opaque JSON the API layer hands through. Per-table
 * shape can be tightened later by composing `z.object({...})` on top.
 *
 * Date columns (`fecha_ingreso`, `vigente_desde`, `vigente_hasta`) come back
 * from PostgREST as `YYYY-MM-DD` strings (ISO date), so `z.iso.date()` is the
 * correct wire format. `created_at` / `updated_at` are `timestamptz`, sent
 * as ISO datetime strings, so `z.iso.datetime()` is appropriate; we keep them
 * `.optional()` because the API may not always echo server timestamps.
 */

import { z } from "zod";
import type { UIMessage } from "ai";

// `UserPreferenceWriteSchema` lives in `@/lib/preferences`
// (next to the helper that uses it) and is re-exported here for callers
// that prefer the canonical schemas surface. See that module for the
// rationale behind the placement.
export { UserPreferenceWriteSchema } from "@/lib/preferences";

// ----------------------------------------------------------------------------
// Primitive role enum — used by ChatRequest messages AND the UI Message shape.
// ----------------------------------------------------------------------------

export const RoleSchema = z.enum(["user", "assistant"]);
export type Role = z.infer<typeof RoleSchema>;

// ----------------------------------------------------------------------------
// Message — UI-layer shape (ChatShell reducer payload).
// Includes `timestamp` for display; ChatRequestSchema uses the bare
// role+content form because the wire protocol doesn't carry timestamps.
// ----------------------------------------------------------------------------

export const MessageSchema = z.object({
  role: RoleSchema,
  content: z.string().min(1),
  timestamp: z.string(),
});
export type Message = z.infer<typeof MessageSchema>;

// ----------------------------------------------------------------------------
// Product — mirrors `public.products`.
//
// `categoria` is free text here; the database enum checks the known values.
// `fecha_ingreso` can be null: 19% of the original catalog has no date.
// `precio` must be positive: 0 or less is a loading error.
// ----------------------------------------------------------------------------

export const ProductSchema = z.object({
  id: z.number().int().positive(),
  nombre: z.string().min(1),
  categoria: z.string(),
  precio: z.number().positive(),
  stock: z.number().int().min(0),
  fecha_ingreso: z.iso.date().nullable(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
  // Enriched columns returned by the `search_products` RPC (52-row CSV load).
  // All OPTIONAL + snake_case to match the DB column names exactly — Supabase
  // returns snake_case keys, so we must NOT camelCase here.
  sku: z.string().optional(),
  marca: z.string().optional(),
  descripcion: z.string().nullable().optional(),
  especificaciones: z.array(z.string()).optional(),
  compatibilidad: z.string().nullable().optional(),
  rating: z.number().optional(),
  garantia_meses: z.number().int().optional(),
  recomendado_para: z.string().nullable().optional(),
  imagen_url: z.string().nullable().optional(),
  imagen_verificada: z.string().nullable().optional(),
});
export type Product = z.infer<typeof ProductSchema>;

// ----------------------------------------------------------------------------
// BuscarProductos (`buscar_productos` tool schema).
//
// `BuscarProductosInputSchema` is the parameter contract for the
// `buscar_productos` tool exposed to the LLM in `src/pages/api/chat.ts`. It is
// also the input contract of `searchProducts` in `@/lib/products`, which
// defensively parses it at the entry boundary so invalid input throws before
// any DB call.
//
// `BuscarProductosOutputSchema` mirrors the wire shape of the rows returned
// by `searchProducts`. Note: the augmented `{ ...Product, shortDescription }`
// produced by `searchProducts` is local to the search layer (ProductCard
// re-derives `shortDescription` at render time). The wire schema here is the
// pure `Product` shape.
// ----------------------------------------------------------------------------

export const BuscarProductosInputSchema = z.object({
  query: z.string().min(1),
  categoria: z.string().optional(),
  precio_max: z.number().positive().optional(),
  stock_min: z.number().int().min(0).optional(),
  sort: z.enum(["price_asc", "price_desc"]).optional(),
  // Optional result-count the LLM decides (1..5) based on what the customer
  // asked. Max 5 matches MAX_RECOMMENDATIONS.
  limit: z.number().int().min(1).max(5).optional(),
});
export type BuscarProductosInput = z.infer<typeof BuscarProductosInputSchema>;

export const BuscarProductosOutputSchema = z.array(ProductSchema);
export type BuscarProductosOutput = z.infer<typeof BuscarProductosOutputSchema>;

// ----------------------------------------------------------------------------
// BusinessRule — mirrors `public.business_rules` (per spec deliverable list).
// `valor_json` is `jsonb`; modeled as `unknown` (opaque JSON).
// `vigente_hasta` is nullable (open-ended rules).
// ----------------------------------------------------------------------------

export const BusinessRuleSchema = z.object({
  id: z.number().int().positive(),
  clave: z.string().min(1),
  valor_json: z.unknown(),
  descripcion: z.string().nullable(),
  vigente_desde: z.iso.date(),
  vigente_hasta: z.iso.date().nullable(),
});
export type BusinessRule = z.infer<typeof BusinessRuleSchema>;

// ----------------------------------------------------------------------------
// UserPreference — mirrors `public.user_preferences`. Owned by the
// device, not by the conversation.
// ----------------------------------------------------------------------------

export const UserPreferenceSchema = z.object({
  id: z.number().int().positive(),
  /** Previous owner key; only old rows have it. */
  session_id: z.string().min(1).optional(),
  /**
   * Stable browser identity. Preferences are keyed
   * by this column, NOT the rotating `session_id`.
   */
  device_id: z.string().min(1).optional(),
  clave: z.string().min(1),
  valor: z.string(),
  created_at: z.string().optional(),
});
export type UserPreference = z.infer<typeof UserPreferenceSchema>;

// ----------------------------------------------------------------------------
// GuardarPreferencia (`guardar_preferencia` tool schema).
//
// The agent calls `guardar_preferencia` with `{ key, value }` — a short
// preference key plus its durable value. The chat route maps `key` → `clave`
// and `value` → `valor` before persisting via `saveUserPreference`, which
// re-validates with `UserPreferenceWriteSchema`.
// ----------------------------------------------------------------------------

export const GuardarPreferenciaInputSchema = z.object({
  key: z.string().min(1),
  value: z.string().min(1),
});
export type GuardarPreferenciaInput = z.infer<typeof GuardarPreferenciaInputSchema>;

// ----------------------------------------------------------------------------
// RequestHumanAgent (`request_human_agent` tool schema).
//
// The agent calls this when it detects it cannot resolve the conversation:
// angry customer, payment problem, lost order, policy exception, legal issue,
// or insufficient information. `intent` and `summary` are REQUIRED — the
// escalation row is useless to a human agent without a motive and a case
// summary. `order_id` and free-text `customer_details` are optional context;
// `actions_already_taken` lets the human pick up where the bot left off.
//
// Identity (session_id / device_id) is attached SERVER-SIDE by
// `src/lib/escalation.ts` — the model never supplies it, so it is not part
// of the input schema.
// ----------------------------------------------------------------------------

export const RequestHumanAgentInputSchema = z.object({
  intent: z.string().min(1),
  summary: z.string().min(1),
  customer_details: z.string().min(1).optional(),
  order_id: z.string().min(1).optional(),
  actions_already_taken: z.array(z.string().min(1)).max(20).optional().default([]),
});
export type RequestHumanAgentInput = z.infer<typeof RequestHumanAgentInputSchema>;

// ----------------------------------------------------------------------------
// ChatSession — mirrors `public.chat_sessions`. `messages_jsonb` is opaque
// JSON; per-message shape is Message[] but we type as `unknown` here so the
// shared schema doesn't lock down wire evolution.
// ----------------------------------------------------------------------------

export const ChatSessionSchema = z.object({
  id: z.number().int().positive(),
  session_id: z.string().min(1),
  messages_jsonb: z.unknown(),
  created_at: z.string().optional(),
  updated_at: z.string().optional(),
});
export type ChatSession = z.infer<typeof ChatSessionSchema>;

// ----------------------------------------------------------------------------
// Order — mirrors `public.orders`. `estado` is a `text` column.
// ----------------------------------------------------------------------------

export const OrderSchema = z.object({
  id: z.number().int().positive(),
  session_id: z.string().min(1),
  items_jsonb: z.unknown().optional(),
  total: z.number().min(0),
  estado: z.string(),
  created_at: z.string().optional(),
});
export type Order = z.infer<typeof OrderSchema>;

// ----------------------------------------------------------------------------
// Tool inputs.
//
// Each schema is the parameter contract for one tool registered in
// `src/lib/store-agent.ts`. They live here (single source of truth) so the
// chat route and the executor modules share one validated shape. Output
// shapes reuse the existing `Product` / `Order` / `BusinessRule` schemas
// plus the new `StockRow` / `OrderItem` / `QuoteItem` schemas below.
//
// Note on id types: `products.id` and `orders.id` are `bigint` in the DB
// (migrations 0001), so ids are modeled as `z.number().int().positive()`
// (PostgREST returns bigint as a JSON number), NOT `z.uuid()`.
// ----------------------------------------------------------------------------

export const GetProductInputSchema = z.object({
  product_id: z.number().int().positive(),
});
export type GetProductInput = z.infer<typeof GetProductInputSchema>;

export const CheckStockInputSchema = z.object({
  product_id: z.number().int().positive().nullable().optional(),
  name: z.string().min(1).nullable().optional(),
});
export type CheckStockInput = z.infer<typeof CheckStockInputSchema>;

export const CompareProductsInputSchema = z.object({
  product_ids: z.array(z.number().int().positive()).min(1).max(10),
});
export type CompareProductsInput = z.infer<typeof CompareProductsInputSchema>;

export const GetOrderStatusInputSchema = z.object({
  order_id: z.string().min(1),
});
export type GetOrderStatusInput = z.infer<typeof GetOrderStatusInputSchema>;

export const GetOrderDetailsInputSchema = z.object({
  order_id: z.string().min(1),
});
export type GetOrderDetailsInput = z.infer<typeof GetOrderDetailsInputSchema>;

export const SearchStorePoliciesInputSchema = z.object({
  query: z.string().min(1),
});
export type SearchStorePoliciesInput = z.infer<typeof SearchStorePoliciesInputSchema>;

// Sin parámetros: el device_id lo agrega el servidor, así el modelo no puede
// pedir los datos de otro dispositivo.
export const GetCustomerContextInputSchema = z.object({});
export type GetCustomerContextInput = z.infer<typeof GetCustomerContextInputSchema>;

export const CalculateQuoteInputSchema = z.object({
  items: z
    .array(
      z.object({
        product_id: z.number().int().positive(),
        qty: z.number().int().positive().default(1),
      })
    )
    .min(1),
});
export type CalculateQuoteInput = z.infer<typeof CalculateQuoteInputSchema>;

// ----------------------------------------------------------------------------
// Cart — per-conversation simulated shopping cart.
//
// The cart is a plain `CartItem[]` persisted under
// `conversation_state.state.cart` (jsonb). The tools `add_to_cart`,
// `remove_from_cart`, `clear_cart` and `view_cart` in `@/lib/store-agent`
// read/write it through `deps.getCart` / `deps.setCart`, and every mutation
// emits a `data-cart` part so the client refreshes the CartPanel.
//
// `product_id` mirrors the products row's numeric id (bigint → JSON number),
// the same convention used by `GetProductInputSchema`. `CartItem` is exported
// from here so the server tools and the client panel share one type.
// ----------------------------------------------------------------------------

export const CartItemSchema = z.object({
  product_id: z.number().int().positive(),
  nombre: z.string().min(1),
  categoria: z.string(),
  precio: z.number().positive(),
  /**
   * Quantity of this product in the cart (min 1). Adding an already-present
   * product increments it; `set_quantity` sets it exactly (and removes the
   * item when it reaches <= 0).
   *
   * `.optional().default(1)` tolerates LEGACY cart rows persisted before
   * `cantidad` existed (in `conversation_state.state.cart`). Parsing such a
   * row yields `cantidad: 1` instead of a validation error, so the read
   * path never surfaces an `undefined` quantity to the client.
   */
  cantidad: z.number().int().min(1).optional().default(1),
  /**
   * Product image URL snapshot taken when the item is added to the cart
   * (mirrors `products.imagen_url`, nullable when the product has no image).
   * Stored on the CartItem so the CartPanel thumbnail renders without a
   * re-fetch.
   */
  imagen_url: z.string().nullable(),
});
export type CartItem = z.infer<typeof CartItemSchema>;

/**
 * Normalize an arbitrary persisted cart (`conversation_state.state.cart`) into
 * a safe `CartItem[]` with every field defaulted. A row PERSISTED BEFORE the
 * `cantidad` field existed has no `cantidad` — without normalization the
 * client's Total (`sum(precio * cantidad)`) would compute `undefined` → `NaN`.
 *
 * Defensive rules per row:
 *   - `product_id`: `Number(row.product_id)` (or 0).
 *   - `nombre` / `categoria`: kept when a string, else `""`.
 *   - `precio`: kept when a number, else `Number(row.precio) || 0`.
 *   - `imagen_url`: kept when a string, else `null`.
 *   - `cantidad`: `Number(row.cantidad)`; if it is NOT a positive integer
 *     (`Number.isInteger(x) && x >= 1`) it defaults to `1`.
 *   - Líneas repetidas del mismo producto (guardadas por una versión anterior):
 *     queda una sola, con la última cantidad escrita.
 */
export function normalizeCart(items: unknown): CartItem[] {
  if (!Array.isArray(items)) return [];
  const lines = items.map((row): CartItem => {
    const r = (row ?? {}) as Record<string, unknown>;

    const rawPrecio = r.precio;
    const precio = typeof rawPrecio === "number" ? rawPrecio : Number(rawPrecio) || 0;

    const rawCantidad = r.cantidad;
    const cantidadNum = Number(rawCantidad);
    const cantidad =
      Number.isInteger(cantidadNum) && cantidadNum >= 1 ? cantidadNum : 1;

    return {
      product_id: Number(r.product_id) || 0,
      nombre: typeof r.nombre === "string" ? r.nombre : "",
      categoria: typeof r.categoria === "string" ? r.categoria : "",
      precio,
      cantidad,
      imagen_url: typeof r.imagen_url === "string" ? r.imagen_url : null,
    };
  });
  return [...new Map(lines.map((l) => [l.product_id, l])).values()];
}

export const AddToCartInputSchema = z.object({
  product_id: z.number().int().positive(),
  /**
   * Optional quantity to add (default 1). When the product is already in the
   * cart, its `cantidad` is incremented by this amount.
   */
  cantidad: z.number().int().min(1).optional().default(1),
});
// `z.input`: `cantidad` es opcional para quien llama a la herramienta.
export type AddToCartInput = z.input<typeof AddToCartInputSchema>;

export const RemoveFromCartInputSchema = z.object({
  product_id: z.number().int().positive(),
});
export type RemoveFromCartInput = z.infer<typeof RemoveFromCartInputSchema>;

export const ClearCartInputSchema = z.object({});
export type ClearCartInput = z.infer<typeof ClearCartInputSchema>;

export const ViewCartInputSchema = z.object({});
export type ViewCartInput = z.infer<typeof ViewCartInputSchema>;

// ----------------------------------------------------------------------------
// Tool outputs.
// ----------------------------------------------------------------------------

export const StockRowSchema = z.object({
  id: z.number().int().positive(),
  nombre: z.string(),
  categoria: z.string(),
  stock: z.number().int().min(0),
});
export type StockRow = z.infer<typeof StockRowSchema>;

export const OrderItemSchema = z.object({
  product_id: z.number().int().positive(),
  nombre: z.string(),
  precio: z.number().min(0),
  qty: z.number().int().positive(),
});
export type OrderItem = z.infer<typeof OrderItemSchema>;

export const QuoteItemSchema = z.object({
  product_id: z.number().int().positive(),
  nombre: z.string(),
  qty: z.number().int().positive(),
  unit_price: z.number().min(0),
  line_total: z.number().min(0),
});
export type QuoteItem = z.infer<typeof QuoteItemSchema>;

// ----------------------------------------------------------------------------
// ChatRequest — wire shape for POST /api/chat. The API route validates the
// incoming body with this schema and rejects empty messages / invalid roles.
// ----------------------------------------------------------------------------

export const ChatRequestSchema = z.object({
  messages: z
    .array(
      z.object({
        role: RoleSchema,
        content: z.string().min(1),
      })
    )
    .min(1),
  /**
   * Optional client-provided session id. Mirrored from the `chat_session_id`
   * cookie so the client can survive a cookie-loss edge case (cookie
   * cleared mid-session, browser privacy mode). The server still prefers
   * the cookie value when present — body wins only if the cookie is
   * absent.
   *
   * Server-minted values are UUIDs (`crypto.randomUUID()`), so we accept
   * any non-empty string here — the schema is intentionally permissive
   * because legacy clients may send non-UUID values that get rejected
   * later by the chat route (and a fresh UUID is minted).
   */
  session_id: z.string().min(1).optional(),
  /**
   * Stable browser identity. A UUID created
   * client-side on first visit and persisted in `localStorage`, then sent
   * on every request. The server keys persistent customer preferences by
   * `device_id` so they survive session rotation and can be recalled in
   * later sessions. Optional for backwards-compat with clients that don't
   * send it yet; when absent, preference recall/save is skipped.
   */
  device_id: z.string().min(1).optional(),
});
export type ChatRequest = z.infer<typeof ChatRequestSchema>;

// ----------------------------------------------------------------------------
// AI SDK UIMessage typing
//
// `useChat` from `@ai-sdk/react` v5 is generic over the `UIMessage` shape
// so callers can type their data parts and tool calls. Without an explicit
// type argument, every `parts.find(p => p.type === 'data-products')` returns
// `unknown` and the assistant payload must be cast at every call site.
//
// `ChatDataParts` enumerates the data parts the chat stream MAY emit.
// A new card starts by adding its key here.
//
// The `data-${key}` naming is the AI SDK 5 convention: `data-products` in
// the wire format ↔ `products` in this map.
// ----------------------------------------------------------------------------

/**
 * Data-part payload map for the chat stream. Each key corresponds to a
 * `data-${key}` part on `UIMessage.parts`.
 *
 * The `[key: string]: unknown` index signature is required because the
 * AI SDK's `UIDataTypes = Record<string, unknown>` constrains data-part
 * maps. Without the index signature, TypeScript rejects `ChatDataParts`
 * when used as the generic argument to `UIMessage`.
 */
export interface ChatDataParts {
  products: { products: Product[] };
  product: { product: Product | null };
  stock: { stock: StockRow[] };
  compare: { products: Product[] };
  orderStatus: { order: Order | null };
  orderDetails: { order: Order | null; items: OrderItem[] };
  policy: { policies: BusinessRule[] };
  customer: {
    recent_orders: Order[];
    preferences: { clave: string; valor: string }[];
  };
  quote: {
    items: QuoteItem[];
    subtotal: number;
    tax: number;
    shipping: number;
    total: number;
  };
  cart: { cart: CartItem[] };
  [key: string]: unknown;
}

/**
 * Project-specific `UIMessage` carrying `ChatDataParts`. Pass as the
 * generic argument to `useChat<ChatUIMessage>(...)` so data-part lookups
 * narrow correctly:
 *
 * ```ts
 * const dataPart = message.parts.find(p => p.type === 'data-products');
 * //    ^? DataUIPart<ChatDataParts> | undefined
 * if (dataPart) dataPart.data.products // typed as Product[]
 * ```
 */
export type ChatUIMessage = UIMessage<unknown, ChatDataParts>;

// ----------------------------------------------------------------------------
// Session update — wire shape for PATCH /api/sessions (rename + pin/unpin).
//
// Both `session_id` and `device_id` are REQUIRED — the device id is the
// ownership gate for the underlying RPCs. `title` and `pinned` are both
// OPTIONAL so a single PATCH can rename, pin/unpin, or do both at once
// (they are applied in order). `title` is trimmed and capped at 80 chars;
// an empty/whitespace-only title is rejected.
// ----------------------------------------------------------------------------

export const SessionUpdateSchema = z.object({
  session_id: z.string().min(1),
  device_id: z.string().min(1),
  title: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .optional(),
  pinned: z.boolean().optional(),
});
export type SessionUpdate = z.infer<typeof SessionUpdateSchema>;
