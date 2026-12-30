/**
 * parseProductMessage — pure parser for the bot's strict product-recommendation
 * marker format.
 *
 * The LLM is instructed (see RECOMMENDATION_GUARDRAILS in src/lib/prompts.ts)
 * to emit a deterministic format so the client can split ONE assistant message
 * into MULTIPLE chat bubbles:
 *   - INTRO text (no product list)
 *   - per-product "[PROD:<id>] <reason>" paragraphs
 *   - a "[CIERRE] <follow-up question>" tail
 *
 * TWO parsing strategies (same output shape):
 *
 *   1. STRICT (primary) — the LLM used our `[PROD:<id>]` / `[CIERRE]` markers.
 *      See the "Parsing rules" block below.
 *   2. NATURAL (fallback) — no `[PROD:` marker is present (the LLM emitted its
 *      own recommendation list, e.g. "1. **Name (ID 18)** - **$399,990** ...").
 *      We key off the `(ID <n>)` anchors found in the message and the `products`
 *      argument, slice the text between consecutive anchors, and extract each
 *      product's reason via the "Por qué te la recomiendo" pattern, plus a
 *      trailing closing question on the last item. This keeps the bubble split
 *      working regardless of which format the LLM chose.
 *
 * When NEITHER strategy finds anything (no markers AND no `(ID <n>)` anchor
 * present in `text` for any product), we return `null` so the caller falls back
 * to rendering the raw assistant message as a single bubble — graceful
 * degradation, nothing breaks.
 *
 * Strict parsing rules
 * --------------------
 *   - Split on /\[PROD:(\d+)\]/g. parts[0] is the intro; the remaining entries
 *     are interleaved (id, content) pairs.
 *   - For each (id, content): if content contains [CIERRE], split at the FIRST
 *     occurrence. Emit a product segment with text = before, and (when
 *     non-empty) a close segment with text = after.
 *   - Strip the literal "[PROD:<id>]" (already consumed by the split) and every
 *     "[CIERRE]" from all emitted text.
 *   - Only emit segments whose text is non-empty.
 *
 * Natural parsing rules
 * ---------------------
 *   - For each `products` entry, find the FIRST `(ID <id>)` in `text`
 *     (/\(ID\s*<id>\)/i). Collect {id, index, end}, sort by index. No hits →
 *     null.
 *   - intro = text before the first hit, cleaned.
 *   - For each hit: body = text between this hit's end and the next hit's start
 *     (or end of string). Extract the reason via the "Por qué te la
 *     recomiendo" regex; otherwise strip the price/header prefix. The LAST hit
 *     also looks for a trailing `¿` closing question.
 *   - Only emit segments whose text is non-empty.
 *
 * The parser does NOT validate that an id exists in `products`; that lookup is
 * the caller's job (so a product segment with an unknown id can still render as
 * plain text). In the natural path, `products` is used to locate the `(ID <n>)`
 * anchors the LLM embedded in its prose.
 */

import type { Product } from "@/lib/schemas";

export type ParsedSegment =
  | { kind: "intro"; text: string }
  | { kind: "product"; text: string; id: number }
  | { kind: "close"; text: string };

const PROD_MARKER_SPLIT_RE = /\[PROD:(\d+)\]/g;
const PROD_MARKER_PRESENT_RE = /\[PROD:\d+\]/;
const CLOSE_MARKER = "[CIERRE]";

/**
 * Natural-format extraction: the reason a product was recommended.
 * Matches "Por qué te la recomiendo:" (accents/whitespace tolerant) and captures
 * the text that follows until a blank line, a closing question ("¿"), or EOS.
 */
const NATURAL_REASON_RE =
  /Por\s*qu[eé]\s*te\s*la\s*recomiendo[:*\s]*([\s\S]+?)(?=\n\s*\n|¿|$)/i;

/**
 * Strip the leading "header remnant" (price/bullet/emoji junk) that precedes
 * the actual product prose when no "Por qué" reason was found.
 */
const NATURAL_HEADER_PREFIX_RE = /^[\s\-\*,\.\(\)\|\$0-9:\s]*/;

/**
 * Strip markdown emphasis (`**`, `*`), backticks, and collapse whitespace.
 */
function cleanText(text: string): string {
  return text
    .replace(/`/g, "")
    .replace(/\*\*/g, "")
    .replace(/\*/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Strip every "[CIERRE]" occurrence from a segment's text.
 */
function stripCloseMarker(text: string): string {
  return text.replace(/\[CIERRE\]/g, "").trim();
}

/**
 * Natural-format fallback. Locates each product via its `(ID <n>)` anchor in
 * the prose, slices the text between anchors, extracts the "Por qué" reason
 * (or strips the header prefix), and captures a trailing closing question on
 * the last item. Returns `null` when no `(ID <n>)` anchor is found at all.
 */
function parseNaturalFormat(
  text: string,
  products: Product[],
): ParsedSegment[] | null {
  const hits: { id: number; index: number; end: number }[] = [];

  for (const product of products) {
    const anchorRe = new RegExp(`\\(ID\\s*${product.id}\\)`, "i");
    const match = anchorRe.exec(text);
    if (match) {
      hits.push({
        id: product.id,
        index: match.index,
        end: match.index + match[0].length,
      });
    }
  }

  // No anchor for any known product → caller falls back to a single bubble.
  if (hits.length === 0) return null;

  hits.sort((a, b) => a.index - b.index);

  const segments: ParsedSegment[] = [];

  const intro = cleanText(text.slice(0, hits[0]!.index));
  if (intro.length > 0) segments.push({ kind: "intro", text: intro });

  for (let i = 0; i < hits.length; i++) {
    const hit = hits[i]!;
    const next = hits[i + 1];
    const body = text.slice(hit.end, next ? next.index : text.length);
    const isLast = i === hits.length - 1;

    const reasonMatch = NATURAL_REASON_RE.exec(body);

    let productText: string;
    let closeText: string | null = null;

    if (reasonMatch) {
      productText = cleanText(reasonMatch[1] ?? "");
      if (isLast) {
        const remainder = body.slice(reasonMatch.index + reasonMatch[0].length);
        const q = remainder.indexOf("¿");
        closeText = q !== -1 ? remainder.slice(q) : null;
      }
    } else if (isLast) {
      const q = body.indexOf("¿");
      if (q !== -1) {
        productText = cleanText(body.slice(0, q).replace(NATURAL_HEADER_PREFIX_RE, ""));
        closeText = body.slice(q);
      } else {
        productText = cleanText(body.replace(NATURAL_HEADER_PREFIX_RE, ""));
      }
    } else {
      productText = cleanText(body.replace(NATURAL_HEADER_PREFIX_RE, ""));
    }

    if (productText.length > 0) {
      segments.push({ kind: "product", text: productText, id: hit.id });
    }
    if (closeText !== null) {
      const cleanedClose = cleanText(closeText);
      if (cleanedClose.length > 0) segments.push({ kind: "close", text: cleanedClose });
    }
  }

  return segments;
}

export function parseProductMessage(
  text: string,
  products: Product[],
): ParsedSegment[] | null {
  // Strict format is primary. Only fall through to the natural-format parser
  // when the LLM did NOT emit our [PROD:<id>] markers.
  if (PROD_MARKER_PRESENT_RE.test(text)) {
    const parts = text.split(PROD_MARKER_SPLIT_RE);
    const segments: ParsedSegment[] = [];

    // parts[0] is everything before the first [PROD:<id>] — the intro.
    const intro = stripCloseMarker(parts[0] ?? "");
    if (intro.length > 0) segments.push({ kind: "intro", text: intro });

    // parts[1], parts[2] … are (id, content) interleaved.
    for (let i = 1; i < parts.length; i += 2) {
      const id = Number(parts[i]);
      const rawContent = parts[i + 1] ?? "";

      let productText: string;
      let closeText: string | null = null;

      const closeIdx = rawContent.indexOf(CLOSE_MARKER);
      if (closeIdx !== -1) {
        productText = rawContent.slice(0, closeIdx);
        closeText = rawContent.slice(closeIdx + CLOSE_MARKER.length);
      } else {
        productText = rawContent;
      }

      const trimmedProduct = stripCloseMarker(productText);
      if (trimmedProduct.length > 0) {
        segments.push({ kind: "product", text: trimmedProduct, id });
      }

      if (closeText !== null) {
        const trimmedClose = stripCloseMarker(closeText);
        if (trimmedClose.length > 0) segments.push({ kind: "close", text: trimmedClose });
      }
    }

    return segments;
  }

  return parseNaturalFormat(text, products);
}
