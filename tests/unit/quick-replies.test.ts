import { describe, expect, it } from "vitest";
import { respuestasRapidas } from "@/lib/quick-replies";

describe("respuestasRapidas", () => {
  it.each([
    ["¿Buscas para 1080p o 1440p?", ["1080p", "1440p", "No lo sé"]],
    ["Listo. ¿Tu placa madre usa DDR4 o DDR5?", ["DDR4", "DDR5", "No lo sé"]],
    [
      "¿Lo quieres para jugar, trabajar o estudiar?",
      ["Jugar", "Trabajar", "Estudiar", "No lo sé"],
    ],
  ])("%s", (texto, esperado) => {
    expect(respuestasRapidas(texto)).toEqual(esperado);
  });

  it("no inventa opciones cuando la pregunta es abierta o no hay pregunta", () => {
    expect(respuestasRapidas("¿Cuál es tu presupuesto?")).toEqual([]);
    expect(respuestasRapidas("DDR4 o DDR5, ambas sirven.")).toEqual([]);
    expect(
      respuestasRapidas(
        "¿Quieres que te muestre alternativas más económicas o que compare estas dos en detalle?",
      ),
    ).toEqual([]);
  });
});
