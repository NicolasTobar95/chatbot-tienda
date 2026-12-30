/** Error messages shown in the chat, shared by the API and the interface. */

export const GENERIC_ERROR =
  "Perdón, hubo un problema al procesar tu consulta. Prueba de nuevo en un momento.";

export const RATE_LIMITED_ERROR =
  "Estamos recibiendo muchas consultas. Prueba de nuevo en un minuto.";

/**
 * Message for an error that happens while the reply is being generated. The
 * SDK wraps the provider's error in a `RetryError` once it runs out of
 * retries, so the status code can be in the error itself or in `lastError`.
 */
export function streamErrorMessage(error: unknown): string {
  const { statusCode, lastError } = (error ?? {}) as {
    statusCode?: number;
    lastError?: { statusCode?: number };
  };
  return (statusCode ?? lastError?.statusCode) === 429
    ? RATE_LIMITED_ERROR
    : GENERIC_ERROR;
}
