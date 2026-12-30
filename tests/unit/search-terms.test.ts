/**
 * Unit tests for `src/lib/search-terms.ts` — category aliases, expansions,
 * and the `normalizeSearchInput` dictionary-driven normalization.
 *
 * Strategy: pure unit tests asserting that partial/singular aliases resolve
 * to the real DB category (Bug 2) and that expansions drive the query.
 */

import { describe, it, expect } from "vitest";
import {
  CATEGORY_ALIASES,
  SEARCH_EXPANSIONS,
  VALID_CATEGORIES,
  normalizeSearchInput,
} from "@/lib/search-terms";

function norm(query: string) {
  return normalizeSearchInput({ query });
}

describe("search-terms — partial/singular GPU aliases (Bug 2)", () => {
  it("resolves 'tarjeta' to Tarjetas Gráficas", () => {
    expect(norm("tarjeta").categoria).toBe("Tarjetas Gráficas");
  });

  it("resolves 'grafico' and 'graficos' to Tarjetas Gráficas", () => {
    expect(norm("grafico").categoria).toBe("Tarjetas Gráficas");
    expect(norm("graficos").categoria).toBe("Tarjetas Gráficas");
  });

  it("resolves 'placa' to Tarjetas Gráficas", () => {
    expect(norm("placa").categoria).toBe("Tarjetas Gráficas");
  });

  it("resolves 'video card' to Tarjetas Gráficas", () => {
    expect(norm("video card").categoria).toBe("Tarjetas Gráficas");
  });

  it("expands 'tarjeta' to RTX for the RPC query", () => {
    const result = norm("tarjeta");
    expect(result.categoria).toBe("Tarjetas Gráficas");
    expect(result.query).toBe("RTX");
  });
});

describe("search-terms — refrigeración aliases (Bug 2)", () => {
  it("registers Refrigeración as a valid category", () => {
    expect(VALID_CATEGORIES).toContain("Refrigeración");
  });

  it("resolves 'ventilador' to Refrigeración", () => {
    expect(norm("ventilador").categoria).toBe("Refrigeración");
  });

  it("resolves 'ventiladores' to Refrigeración", () => {
    expect(norm("ventiladores").categoria).toBe("Refrigeración");
  });

  it("resolves 'cooler' and 'coolers' to Refrigeración", () => {
    expect(norm("cooler").categoria).toBe("Refrigeración");
    expect(norm("coolers").categoria).toBe("Refrigeración");
  });

  it("resolves 'refrigeracion' (unaccented) to Refrigeración", () => {
    expect(norm("refrigeracion").categoria).toBe("Refrigeración");
  });

  it("resolves 'refrigeracion liquida' to Refrigeración", () => {
    expect(norm("refrigeracion liquida").categoria).toBe("Refrigeración");
  });

  it("expands 'ventilador' to the Ventilador query and sets categoria", () => {
    const result = norm("ventilador");
    expect(result.categoria).toBe("Refrigeración");
    expect(result.query).toBe("Ventilador");
    expect(SEARCH_EXPANSIONS["ventilador"]).toContain("Refrigeración");
  });
});

describe("search-terms — existing behavior preserved", () => {
  it("keeps 'fuente' mapped to Fuentes de Poder with its expansion", () => {
    expect(CATEGORY_ALIASES["fuente"]).toBe("Fuentes de Poder");
    expect(SEARCH_EXPANSIONS["fuente"]).toContain("Fuentes de Poder");
    expect(norm("fuente").categoria).toBe("Fuentes de Poder");
  });

  it("keeps a real category name passed explicitly as categoria", () => {
    const result = normalizeSearchInput({
      query: "tarjeta",
      categoria: "Procesadores",
    });
    expect(result.categoria).toBe("Procesadores");
  });
});

describe("search-terms — whole-word category resolution from verbose queries", () => {
  it("detects 'Memorias RAM' from the verbose phrase 'tu ram mas barata'", () => {
    const result = norm("tu ram mas barata");
    expect(result.categoria).toBe("Memorias RAM");
    expect(result.query).toBe("Memorias RAM");
  });

  it("detects 'Memorias RAM' from exact 'ram' and expands the query", () => {
    const result = norm("ram");
    expect(result.categoria).toBe("Memorias RAM");
    expect(result.query).toBe("Memorias RAM");
  });

  it("detects 'Memorias RAM' with longest-alias precedence from 'memoria ram x2'", () => {
    const result = norm("memoria ram x2");
    expect(result.categoria).toBe("Memorias RAM");
    expect(result.query).toBe("Memorias RAM");
  });

  it("detects 'Tarjetas Gráficas' from 'necesito una tarjeta grafica'", () => {
    const result = norm("necesito una tarjeta grafica");
    expect(result.categoria).toBe("Tarjetas Gráficas");
    expect(result.query).toBe("RTX");
  });

  it("does NOT detect 'ram' inside 'programa' (word boundary)", () => {
    const result = norm("programa");
    expect(result.categoria).toBeUndefined();
  });

  it("keeps 'tarjeta grafica' exact-match regression working", () => {
    const result = norm("tarjeta grafica");
    expect(result.categoria).toBe("Tarjetas Gráficas");
    expect(result.query).toBe("RTX");
  });

  it("resolves an explicit nickname categoria to the real name", () => {
    const result = normalizeSearchInput({
      query: "hola",
      categoria: "ram",
    });
    expect(result.categoria).toBe("Memorias RAM");
  });

  it("keeps an unknown explicit categoria verbatim (best-effort)", () => {
    const result = normalizeSearchInput({
      query: "hola",
      categoria: "Cosas Raras",
    });
    expect(result.categoria).toBe("Cosas Raras");
  });
});

describe("plurales y placa base", () => {
  it.each([
    ["Listame las rams que tienes", "Memorias RAM"],
    ["memorias", "Memorias RAM"],
    ["placa base AM5", "Tarjetas Madre"],
    ["placas base", "Tarjetas Madre"],
    ["una tarjeta madre", "Tarjetas Madre"],
    ["placa de video", "Tarjetas Gráficas"],
  ])("%s → %s", (query, categoria) => {
    expect(normalizeSearchInput({ query }).categoria).toBe(categoria);
  });
});
