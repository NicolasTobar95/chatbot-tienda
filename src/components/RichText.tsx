import { Fragment } from "react";

/**
 * Muestra el texto del asistente con el formato mínimo que usa el modelo: `**negrita**` y
 * viñetas al inicio de línea. Un `**` sin cerrar (texto que aún se está escribiendo) se oculta.
 */
export function RichText({ text }: { text: string }) {
  const parts = text.replace(/^(\s*)[*-]\s+/gm, "$1• ").split(/\*\*([^*\n]+)\*\*/g);
  return (
    <>
      {parts.map((part, i) =>
        i % 2 === 1 ? (
          <strong key={i} className="font-semibold">
            {part}
          </strong>
        ) : (
          <Fragment key={i}>{part.replace(/\*\*/g, "")}</Fragment>
        ),
      )}
    </>
  );
}
