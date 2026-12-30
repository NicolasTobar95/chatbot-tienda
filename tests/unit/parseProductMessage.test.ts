/**
 * parseProductMessage unit tests — pure parser coverage for the strict
 * product-marker format described in src/lib/parseProductMessage.ts.
 *
 * Focus: marker detection (fallback), intro/product/close segmentation, [CIERRE]
 * splitting, and marker stripping. The products array is passed through but the
 * parser intentionally does NOT filter by id — id→card matching is ChatShell's
 * job.
 */

import { describe, it, expect } from "vitest";
import { parseProductMessage, type ParsedSegment } from "@/lib/parseProductMessage";
import type { Product } from "@/lib/schemas";

const products: Product[] = [
  { id: 18, nombre: "RTX 4060", categoria: "GPU", precio: 300, stock: 5, fecha_ingreso: "2025-01-01" },
  { id: 19, nombre: "RTX 4070", categoria: "GPU", precio: 500, stock: 5, fecha_ingreso: "2025-01-01" },
  { id: 21, nombre: "RTX 4090", categoria: "GPU", precio: 1500, stock: 5, fecha_ingreso: "2025-01-01" },
];

describe("parseProductMessage", () => {
  it("returns null when no [PROD:<id>] marker is present (fallback trigger)", () => {
    const text =
      "Tenemos varias opciones según tu presupuesto. ¿Buscas para 1080p o 1440p?";
    expect(parseProductMessage(text, products)).toBeNull();
  });

  it("splits intro, per-product, and close segments in order", () => {
    const text =
      "Tenemos varias tarjetas según tu presupuesto.\n" +
      "[PROD:18] Opción equilibrada para gaming 1080p/1440p con gran relación calidad-precio.\n" +
      "[PROD:19] Arquitectura moderna de la serie 40, eficiente y con DLSS 3.\n" +
      "[PROD:21] Tope de gama para 4K/8K y creación profesional.\n" +
      "[CIERRE] ¿Buscas para 1080p o 1440p?";

    const parsed = parseProductMessage(text, products);
    expect(parsed).not.toBeNull();

    const kinds = (parsed as ParsedSegment[]).map((s) => s.kind);
    expect(kinds).toEqual(["intro", "product", "product", "product", "close"]);

    expect((parsed as ParsedSegment[])[0]).toMatchObject({
      kind: "intro",
      text: "Tenemos varias tarjetas según tu presupuesto.",
    });

    const productSegs = (parsed as ParsedSegment[]).filter((s) => s.kind === "product");
    expect(productSegs.map((s) => (s as { id: number }).id)).toEqual([18, 19, 21]);
    expect(productSegs[0]!.text).toBe(
      "Opción equilibrada para gaming 1080p/1440p con gran relación calidad-precio.",
    );

    const close = (parsed as ParsedSegment[]).find((s) => s.kind === "close");
    expect(close?.text).toBe("¿Buscas para 1080p o 1440p?");
  });

  it("strips literal [PROD:<id>] and [CIERRE] markers from emitted text", () => {
    const text =
      "Intro.[PROD:18] Razón con [CIERRE] texto extra.[CIERRE] Pregunta final";
    const parsed = parseProductMessage(text, products);
    const flat = (parsed as ParsedSegment[]).map((s) => s.text).join("|");
    expect(flat).not.toContain("[PROD:18]");
    expect(flat).not.toContain("[CIERRE]");
  });

  it("emits a close segment only when non-empty after [CIERRE]", () => {
    const text = "Intro.[PROD:18] Razón.[CIERRE]   ";
    const parsed = parseProductMessage(text, products);
    expect((parsed as ParsedSegment[]).some((s) => s.kind === "close")).toBe(false);
  });

  it("does not require ids to exist in products (caller resolves the card)", () => {
    const text = "Intro.[PROD:999] Producto no presente en el rail.[CIERRE] ¿Siguiente?";
    const parsed = parseProductMessage(text, products);
    const prod = (parsed as ParsedSegment[]).find((s) => s.kind === "product");
    expect((prod as { id: number }).id).toBe(999);
  });

  it("parses the natural LLM recommendation list (no [PROD:] markers)", () => {
    const naturalProducts: Product[] = [
      { id: 18, nombre: "RTX 3060 Ti", categoria: "GPU", precio: 399990, stock: 58, fecha_ingreso: "2025-01-01" },
      { id: 19, nombre: "RTX 4060 Ti", categoria: "GPU", precio: 399990, stock: 52, fecha_ingreso: "2025-01-01" },
      { id: 21, nombre: "RTX 4090", categoria: "GPU", precio: 1599990, stock: 59, fecha_ingreso: "2025-01-01" },
    ];

    const text =
      "¡Sí, tenemos tarjetas gráficas disponibles en stock! Aquí te presento las mejores opciones actuales de nuestro catálogo para diferentes presupuestos y necesidades:\n\n" +
      "1. **NVIDIA GeForce RTX 3060 Ti (Founders Edition) (ID 18)** - **$399,990** (Stock: 58)\n" +
      "   - *Por qué te la recomiendo:* Una opción excelente y equilibrada para gaming en 1080p y 1440p con una gran relación calidad-precio.\n\n" +
      "2. **NVIDIA GeForce RTX 4060 Ti (ID 19)** - **$399,990** (Stock: 52)\n" +
      "   - *Por qué te la recomiendo:* Ideal si buscás la arquitectura más moderna de la serie 40, con gran eficiencia energética y DLSS 3 al mismo precio que la anterior.\n\n" +
      "3. **NVIDIA GeForce RTX 4090 (ID 21)** - **$1,599,990** (Stock: 59)\n" +
      "   - *Por qué te la recomiendo:* El tope de gama absoluto para gaming en 4K/8K, Inteligencia Artificial y renderizado profesional.\n\n" +
      "¿Te interesa alguna de estas opciones o tenés algún presupuesto o resolución específica en mente?";

    const parsed = parseProductMessage(text, naturalProducts);
    expect(parsed).not.toBeNull();
    expect((parsed as ParsedSegment[]).length).toBe(5);

    const seg = parsed as ParsedSegment[];
    expect(seg[0]?.kind).toBe("intro");
    expect(seg[0]?.text).toContain("tarjetas gráficas");

    const productSegs = seg.filter((s) => s.kind === "product");
    expect(productSegs.map((s) => (s as { id: number }).id)).toEqual([18, 19, 21]);
    expect(productSegs[0]!.text).toContain("equilibrada para gaming");

    const close = seg.find((s) => s.kind === "close");
    expect(close?.text).toContain("¿Te interesa");
  });
});
