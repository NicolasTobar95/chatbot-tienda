/**
 * GET /api/products — restore product recommendation cards on history load.
 *
 * When a user selects an OLD conversation from the sidebar, the persisted
 * assistant messages carry `[PROD:<id>]` markers but the `products` state is
 * empty (it is only populated live via `onFinish`'s `data-products` data part).
 * ChatShell parses the markers out of the history and calls this endpoint with
 * `?ids=1,2,3` to re-hydrate the products so the recommendation cards render.
 *
 * Thin read boundary: calls `compareProducts` (from `@/lib/products`, which
 * runs the `compare_products` RPC) server-side using the service-role client,
 * so the browser never sees a Supabase anon key. Best-effort — any failure
 * returns an empty list so the chat thread degrades to plain text.
 *
 * Response shape:
 *   { products: Product[] }
 */

import type { APIRoute } from "astro";
import { getServerSupabase } from "@/lib/supabase";
import { compareProducts } from "@/lib/products";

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

export const GET: APIRoute = async (ctx) => {
  const raw = ctx.url.searchParams.get("ids") ?? "";
  const ids = raw
    .split(",")
    .map((s) => Number(s.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);

  // No / non-numeric ids → nothing to hydrate.
  if (ids.length === 0) {
    return jsonResponse({ products: [] }, { status: 200 });
  }

  // Abuse guard — refuse to fan out an unbounded id list.
  if (ids.length > 50) {
    return jsonResponse({ products: [] }, { status: 200 });
  }

  try {
    const supabase = getServerSupabase();
    const products = await compareProducts(supabase, { product_ids: ids });
    return jsonResponse({ products }, { status: 200 });
  } catch (err) {
    console.error("[api/products] compare failed:", err);
    return jsonResponse({ products: [] }, { status: 200 });
  }
};