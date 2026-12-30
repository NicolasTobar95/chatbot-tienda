/**
 * Stable browser identity. There is no sign-up: the first visit creates a
 * random id in `localStorage`, sent with each request, so the bot can list the
 * previous conversations and remember preferences.
 *
 * Browser-only: `localStorage` does not exist on the server.
 */

const DEVICE_ID_KEY = "chatbot_device_id";

/**
 * Return the stable device id, creating and persisting one on first call.
 * Returns "" when called outside the browser (e.g. SSR) so callers can
 * decide whether to omit `device_id` from the request body.
 */
export function getDeviceId(): string {
  if (typeof window === "undefined" || typeof localStorage === "undefined") {
    return "";
  }
  let id = localStorage.getItem(DEVICE_ID_KEY);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(DEVICE_ID_KEY, id);
  }
  return id;
}
