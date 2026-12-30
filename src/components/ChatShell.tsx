/**
 * ChatShell — main chat island. Wires the React UI to the AI SDK 5
 * `useChat` hook (which owns streaming + message state). Mounted with
 * `client:visible` from `src/pages/index.astro` so the JS bundle ships
 * only when the island enters the viewport.
 *
 * Layout (this file)
 * ------------------
 * `ChatShell` (outer) renders the collapsible `Sidebar` on the left and the
 * `ChatConversation` (inner) on the right. The outer owns:
 *   - `activeSessionId` (the `session_id` currently being talked to) — the
 *     app starts a FRESH chat on entry (a new client UUID) instead of
 *     auto-loading the cookie's last session. The fresh session is persisted
 *     server-side on the first send; past chats stay reachable by clicking
 *     them in the sidebar.
 *   - the device-scoped conversation list (loaded from `GET /api/sessions`),
 *   - the collapsed state.
 *
 * `ChatConversation` (inner) owns the `useChat` hook and all message/rail
 * rendering. It is KEYED by `activeSessionId` so choosing "Nuevo chat" or a
 * past conversation remounts it, resetting the thread to that session. The
 * inner re-arms the sidebar list via `onAfterSend` after each assistant
 * turn (so a freshly-created session shows up in the list).
 *
 * State ownership:
 *   - `messages`, `status`, `error` → owned by `useChat` from `@ai-sdk/react`.
 *   - `products`                    → local React state, populated from
 *                                     `data-products` data parts via `onFinish`.
 *   - `input`                       → local controlled state.
 */

import {
  Fragment,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type RefObject,
} from "react";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import { RichText } from "@/components/RichText";
import type {
  ChatDataParts,
  ChatUIMessage,
  Product,
  CartItem,
} from "@/lib/schemas";
import { parseProductMessage } from "@/lib/parseProductMessage";
import { getDeviceId } from "@/lib/device";
import { ProductRecommendationCard } from "@/components/ProductRecommendationCard";
import { artePara, fondoArte } from "@/components/ProductArt";
import { Icon } from "@/components/Icon";
import { respuestasRapidas } from "@/lib/quick-replies";
import { formatPrice } from "@/lib/price";
import { GENERIC_ERROR, RATE_LIMITED_ERROR } from "@/lib/chat-errors";
import { ProductsPanel } from "@/components/ProductsPanel";
import { CartPanel } from "@/components/CartPanel";
import { Sidebar, type SidebarConversation } from "@/components/Sidebar";

// ----------------------------------------------------------------------------
// Constants
// ----------------------------------------------------------------------------

const DEFAULT_GREETING =
  "Hola, soy tu asistente de catálogo. Pregúntame por una categoría o un producto.";

/** Accesos de la conversación vacía. */
const CATEGORIAS = [
  { categoria: "Tarjetas Gráficas", nombre: "Gráficas", pregunta: "Muéstrame tarjetas gráficas" },
  { categoria: "Procesadores", nombre: "Procesadores", pregunta: "Muéstrame procesadores" },
  { categoria: "Memorias RAM", nombre: "Memorias", pregunta: "Muéstrame memorias RAM" },
  { categoria: "Almacenamiento", nombre: "Discos", pregunta: "Muéstrame almacenamiento" },
];

const API_PATH = "/api/chat";

/** Max automatic retries when the model returns an empty response. */
const MAX_EMPTY_RESPONSE_RETRIES = 2;

// ----------------------------------------------------------------------------
// AssistantAvatar — circular chat/bot badge shown to the left of assistant
// bubbles AND next to the "Escribiendo…" indicator while the assistant types.
// Decorative (`aria-hidden`); the adjacent sr-only label already announces
// the role to assistive tech.
// ----------------------------------------------------------------------------

function AssistantAvatar() {
  return (
    <span
      aria-hidden="true"
      className="marca mt-0.5 inline-flex size-9 shrink-0 items-center justify-center rounded-(--radius-md) text-white"
    >
      <Icon name="bot" />
    </span>
  );
}

// ----------------------------------------------------------------------------
// MessageBubble — single AI SDK UIMessage renderer (assistant / user).
// ----------------------------------------------------------------------------

function MessageBubble({
  message,
  isLoading = false,
}: {
  message: ChatUIMessage;
  isLoading?: boolean;
}) {
  const isUser = message.role === "user";
  const labelId = useId();
  const [isoNow, setIsoNow] = useState<string>("");
  useEffect(() => {
    setIsoNow(new Date().toISOString());
  }, [message.id]);
  const timeText = useMemo(() => {
    if (!isoNow) return "";
    const d = new Date(isoNow);
    return Number.isNaN(d.getTime())
      ? isoNow
      : d.toLocaleTimeString("es-CL", { hour: "2-digit", minute: "2-digit" });
  }, [isoNow]);

  const roleLabel = isUser ? "Tú" : "Asistente";
  const textParts = message.parts
    .map((part, idx) => ({ part, idx }))
    .filter(({ part }) => part.type === "text") as Array<{
      part: { type: "text"; text: string; state?: string };
      idx: number;
    }>;
  // True while the model is still generating this message (the text part is
  // marked "streaming" and may be empty). Used to avoid showing the empty-
  // response fallback prematurely while the assistant is thinking.
  const isStreaming = message.parts.some(
    (p) => (p as { state?: string }).state === "streaming",
  );

  return (
    <li
      className={
        isUser
          ? "flex animate-fade-in flex-col gap-1"
          : // El saludo ya viene dibujado: animarlo retrasa la primera vista.
            `flex items-start gap-2 ${message.id === "greeting" ? "" : "animate-fade-in"}`
      }
      data-role={message.role}
    >
      {isUser ? null : <AssistantAvatar />}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="sr-only">
          {roleLabel}
        </span>
        <article
          role="article"
          aria-labelledby={labelId}
          className={
            isUser
              ? "accion self-end max-w-[85%] rounded-(--radius-xl) rounded-br-sm px-4 py-2.5 font-medium text-(--color-accent-ink)"
              : "self-start max-w-full sm:max-w-[85%] rounded-(--radius-xl) rounded-tl-sm border border-(--color-border) bg-(--color-surface-raised) px-4 py-3 text-(--color-ink) shadow-(--shadow-bubble)"
          }
        >
          <span id={labelId} className="sr-only">
            {roleLabel} dijo:
          </span>
          <div className="whitespace-pre-wrap break-words text-[0.9375rem] leading-relaxed">
            {textParts.length === 0 ? (
              // Still streaming → keep it blank (the "Escribiendo…" indicator
              // shows separately). Only show the empty-response fallback once
              // the message is COMPLETE and actually has no text.
              isStreaming || isLoading ? (
                <span aria-hidden="true"> </span>
              ) : isUser ? (
                " "
              ) : (
                "No pude generar una respuesta. ¿Puedes reformular tu consulta?"
              )
            ) : (
              textParts.map(({ part, idx }) => (
                <p key={`${message.id}-text-${idx}`}>
                  <RichText
                    text={part.text
                      .replace(/\[(?:PROD|PRODUCTO):\d+\]/g, "")
                      .replace(/\[CIERRE\]/g, "")}
                  />
                </p>
              ))
            )}
          </div>
        </article>
        <time
          dateTime={isoNow}
          suppressHydrationWarning
          className={
            isUser
              ? "self-end text-[0.8125rem] text-(--color-ink-muted)"
              : "self-start text-[0.8125rem] text-(--color-ink-muted)"
          }
        >
          {timeText}
        </time>
      </div>
    </li>
  );
}

// ----------------------------------------------------------------------------
// ChatConversation — inner, keyed by the active session id.
// ----------------------------------------------------------------------------

interface CartRevisionGuard {
  /** Bump on every manual client cart mutation so its result wins. */
  bump: () => void;
  /** Snapshot the revision right before a message is sent. */
  capture: () => void;
  /**
   * True when no manual cart mutation happened since the current stream
   * started — only then is a `data-cart` from `onFinish` trusted.
   */
  shouldApplyCart: () => boolean;
}

interface ChatConversationProps {
  sessionId?: string;
  initialGreeting?: string;
  onAfterSend?: () => void;
  products?: Product[];
  onProductsChange?: (products: Product[]) => void;
  cart?: CartItem[];
  onCartChange?: (cart: CartItem[]) => void;
  cartRevisionGuard?: CartRevisionGuard;
  onAddToCart?: (productId: number) => void;
  onVerCarrito?: () => void;
  /** Deja aquí la función para enviar un mensaje desde fuera (carrito). */
  enviarRef?: RefObject<((texto: string) => void) | null>;
}

function ChatConversation({
  sessionId,
  initialGreeting = DEFAULT_GREETING,
  onAfterSend,
  products = [],
  onProductsChange,
  cart = [],
  onCartChange,
  cartRevisionGuard,
  onAddToCart,
  onVerCarrito,
  enviarRef,
}: ChatConversationProps) {
  const [input, setInput] = useState("");
  const [retryText, setRetryText] = useState<string | null>(null);

  // Todos los productos vistos en la conversación: así las tarjetas de una
  // respuesta anterior siguen ahí cuando llega otra búsqueda.
  const [conocidos, setConocidos] = useState<Product[]>([]);
  useEffect(() => {
    if (products.length === 0) return;
    setConocidos((previos) => {
      const ids = new Set(products.map((p) => p.id));
      return [...previos.filter((p) => !ids.has(p.id)), ...products];
    });
  }, [products]);
  const enCarrito = useMemo(() => new Set(cart.map((i) => i.product_id)), [cart]);
  const unidades = cart.reduce((n, i) => n + (i.cantidad ?? 1), 0);
  const total = cart.reduce((n, i) => n + i.precio * (i.cantidad ?? 1), 0);

  const listRef = useRef<HTMLOListElement>(null);
  // Retry budget for empty assistant responses (see onFinish).
  const retryCountRef = useRef(0);
  // Default to a permissive no-op guard so a bare render still works; the
  // outer `ChatShell` always supplies the real one.
  const cartGuard: CartRevisionGuard = cartRevisionGuard ?? {
    bump: () => undefined,
    capture: () => undefined,
    shouldApplyCart: () => true,
  };
  const labelId = useId();

  const greetingMessage = useMemo<ChatUIMessage | null>(
    () =>
      initialGreeting
        ? {
            id: "greeting",
            role: "assistant",
            parts: [{ type: "text", text: initialGreeting }],
          }
        : null,
    [initialGreeting],
  );

  const { messages, sendMessage, status, error, regenerate, clearError, setMessages } =
    useChat<ChatUIMessage>({
      ...(sessionId ? { id: sessionId } : {}),
      transport: new DefaultChatTransport<ChatUIMessage>({
        api: API_PATH,
        prepareSendMessagesRequest: ({ id, messages: msgs }) => ({
          body: {
            messages: msgs
              .filter((m) => {
                const text = m.parts
                  .filter((p) => p.type === "text")
                  .map((p) => (p as { type: "text"; text: string }).text)
                  .join("");
                return text.length > 0;
              })
              .map((m) => ({
                role: m.role,
                content: m.parts
                  .filter((p) => p.type === "text")
                  .map((p) => (p as { type: "text"; text: string }).text)
                  .join(""),
              })),
            session_id: id,
            device_id: getDeviceId(),
          },
        }),
      }),
      onError: (err) => {
        console.error("[ChatShell] useChat error:", err);
      },
      onFinish: ({ message }) => {
        // Aggregate products from ALL `data-products` parts, not just the
        // first. In a multi-step tool response the model may call
        // `buscar_productos` several times (the first attempt can return 0
        // results before a retry); `.find` would only read the first (possibly
        // empty) part and leave the product cards unpopulated. Merge unique
        // by id so cards always render.
        const dataParts = message.parts.filter(
          (p) => p.type === "data-products",
        ) as { type: "data-products"; data: ChatDataParts["products"] }[];
        const merged: Product[] = [];
        const seen = new Set<number>();
        for (const part of dataParts) {
          const productsArr = part.data?.products;
          if (Array.isArray(productsArr)) {
            for (const prod of productsArr) {
              if (!seen.has(prod.id)) {
                seen.add(prod.id);
                merged.push(prod);
              }
            }
          }
        }
        if (merged.length > 0) {
          // REPLACE with the LAST response's products only: the panel shows
          // just the latest suggestion, not everything from the conversation.
          onProductsChange?.(merged);
        }

        // Aggregate the cart from ALL `data-cart` parts. Each cart tool emits
        // the FULL cart, so the last part always reflects the latest state
        // (e.g. add → remove in one multi-step turn still lands on the final
        // cart).
        //
        // A `data-cart` payload is a SNAPSHOT taken when the bot's cart tool
        // ran — it does NOT know about a manual "Añadir al carrito" the user
        // clicks while this stream is still in flight. If a manual mutation
        // happened after this stream started (the guard's revision changed),
        // the client cart is authoritative and the stale snapshot must NOT
        // overwrite it.
        const cartParts = message.parts.filter(
          (p) => p.type === "data-cart",
        ) as { type: "data-cart"; data: ChatDataParts["cart"] }[];
        if (cartParts.length > 0) {
          const last = cartParts[cartParts.length - 1]!;
          if (
            Array.isArray(last.data?.cart) &&
            cartGuard.shouldApplyCart()
          ) {
            onCartChange?.(last.data.cart);
          }
        }

        onAfterSend?.();
      },
    });

  const isLoading = status === "submitted" || status === "streaming";

  // Retry an EMPTY assistant response automatically (bounded) so the user
  // doesn't see the "No pude generar" fallback for a transient model stall.
  // Only fires when the stream finished normally (`status === "ready"`, no
  // error, not streaming) and the last assistant message has no text. This is
  // a `useEffect` (NOT `onFinish`) so it never interferes with error handling.
  useEffect(() => {
    if (status !== "ready") return;
    if (retryCountRef.current >= MAX_EMPTY_RESPONSE_RETRIES) return;
    const last = messages[messages.length - 1];
    if (!last || last.role !== "assistant") return;
    const hasText = last.parts.some((p) => p.type === "text");
    if (hasText) return;
    retryCountRef.current += 1;
    cartGuard.capture();
    console.warn("[ChatShell] Respuesta vacía, reintentando…");
    void regenerate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, status]);

  // Seed the conversation with its persisted history when a session is
  // selected. The component is KEYED by `activeSessionId`, so it remounts on
  // every selection; this effect runs once per mount. Best-effort: a failed
  // load leaves the thread on the greeting. Guarded on `sessionId` so the
  // anon / not-yet-selected render skips the network call entirely.
  useEffect(() => {
    if (!sessionId) return;
    const deviceId = getDeviceId();
    if (!deviceId) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(
          `/api/messages?session_id=${encodeURIComponent(sessionId)}` +
            `&device_id=${encodeURIComponent(deviceId)}`,
        );
        if (!res.ok) return;
        const ct = res.headers.get("content-type") ?? "";
        if (!ct.includes("application/json")) return;
        const data = (await res.json()) as {
          messages?: Array<{ id: unknown; role: string; content: string }>;
          cart?: CartItem[];
        };
        if (cancelled) return;

        // Restore the persisted cart so the CartPanel is populated when a past
        // conversation is reopened. Read before the messages early-return so a
        // (hypothetical) empty history still restores a non-empty cart.
        if (Array.isArray(data.cart)) {
          onCartChange?.(data.cart);
        }

        if (!Array.isArray(data.messages) || data.messages.length === 0) return;
        if (cancelled) return;
        setMessages(
          data.messages.map((m) => ({
            id: String(m.id),
            role: m.role as "user" | "assistant",
            parts: [{ type: "text", text: m.content }],
          })),
        );

        // Restore product recommendations referenced by the persisted history
        // so the cards render on reload. `products` is otherwise only
        // populated during LIVE streaming via `onFinish` (`data-products`);
        // here we re-hydrate it from the `[PROD:<id>]` / `(ID <n>)` markers
        // baked into the assistant text. Best-effort — a failure leaves
        // products unchanged and the thread degrades to plain text.
        const productIds = new Set<number>();
        for (const m of data.messages) {
          if (m.role !== "assistant") continue;
          const strictRe = /\[PROD:(\d+)\]/g;
          let strictMatch: RegExpExecArray | null;
          while ((strictMatch = strictRe.exec(m.content)) !== null) {
            productIds.add(Number(strictMatch[1]));
          }
          const naturalRe = /\(ID\s+(\d+)\)/g;
          let naturalMatch: RegExpExecArray | null;
          while ((naturalMatch = naturalRe.exec(m.content)) !== null) {
            productIds.add(Number(naturalMatch[1]));
          }
        }
        if (productIds.size === 0) return;
        if (cancelled) return;
        try {
          const prodRes = await fetch(
            `/api/products?ids=${[...productIds].join(",")}`,
          );
          if (!prodRes.ok) return;
          const prodData = (await prodRes.json()) as { products?: Product[] };
          if (
            !cancelled &&
            Array.isArray(prodData.products) &&
            prodData.products.length > 0
          ) {
            onProductsChange?.(prodData.products);
          }
        } catch {
          // Best-effort — a failed product restore leaves products unchanged.
        }
      } catch {
        // Best-effort — a failed history load keeps the greeting.
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  useEffect(() => {
    const node = listRef.current;
    if (!node) return;
    node.scrollTop = node.scrollHeight;
  }, [messages.length, isLoading]);

  // The server HTML shows the form before React can handle it. Until then the
  // button is off, because sending would reload the page and lose the message.
  // Whatever was typed meanwhile is kept.
  const [ready, setReady] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (inputRef.current?.value) setInput(inputRef.current.value);
    setReady(true);
  }, []);

  function handleInputChange(event: ChangeEvent<HTMLInputElement>) {
    setInput(event.target.value);
  }

  function enviar(texto: string) {
    const trimmed = texto.trim();
    if (trimmed.length === 0 || isLoading) return;
    setRetryText(trimmed);
    retryCountRef.current = 0;
    cartGuard.capture();
    void sendMessage({ text: trimmed });
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isLoading || input.trim().length === 0) return;
    setInput("");
    enviar(input);
  }

  useEffect(() => {
    if (enviarRef) enviarRef.current = enviar;
  });

  function handleRetry() {
    clearError();
    cartGuard.capture();
    if (retryText !== null) {
      const text = retryText;
      setRetryText(null);
      void sendMessage({ text });
    } else {
      void regenerate();
    }
  }

  function handleClear() {
    setMessages([]);
    setConocidos([]);
    onProductsChange?.([]);
    setRetryText(null);
  }

  const textoDe = (message: ChatUIMessage) =>
    message.parts
      .filter((p) => p.type === "text")
      .map((p) => (p as { type: "text"; text: string }).text)
      .join("");
  const segmentos = new Map(
    messages.map((m) => [
      m.id,
      m.role === "assistant" && conocidos.length > 0
        ? parseProductMessage(textoDe(m), conocidos)
        : null,
    ]),
  );
  // Productos de la última respuesta que el texto no presentó uno a uno.
  const presentados = new Set(
    [...segmentos.values()].flatMap((lista) =>
      (lista ?? []).flatMap((s) => (s.kind === "product" ? [s.id] : [])),
    ),
  );
  const sinPresentar = products.filter((p) => !presentados.has(p.id));
  const ultimo = messages[messages.length - 1];
  const opciones =
    !isLoading && !error && ultimo?.role === "assistant"
      ? respuestasRapidas(textoDe(ultimo))
      : [];

  return (
    <section
      aria-labelledby={`${labelId}-title`}
      className="mx-auto flex h-full min-h-0 w-full max-w-5xl flex-1 flex-col gap-3 overflow-hidden px-3 py-3 sm:px-6 sm:py-5"
    >
      <header className="flex items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3">
          <span className="marca inline-flex size-12 shrink-0 items-center justify-center rounded-(--radius-lg) text-white">
            <Icon name="bot" className="size-7" />
          </span>
          <div className="min-w-0">
            <h1
              id={`${labelId}-title`}
              className="font-display text-xl font-semibold leading-tight tracking-tight text-(--color-ink) sm:text-2xl"
            >
              Chat de catálogo
            </h1>
            <p className="text-sm text-(--color-success)">● En línea</p>
          </div>
        </div>
        <button
          type="button"
          onClick={handleClear}
          className="inline-flex min-h-11 items-center gap-2 rounded-(--radius-md) border border-(--color-border) px-3.5 text-sm font-medium text-(--color-ink) transition hover:border-(--color-accent)/60"
        >
          <Icon name="reiniciar" className="size-4" />
          Reiniciar
        </button>
      </header>

      <ol
        ref={listRef}
        role="log"
        aria-live="polite"
        aria-busy={isLoading}
        aria-label="Historial de mensajes"
        className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto py-2 pr-1"
      >
        {messages.length === 0 && greetingMessage ? (
          <>
            <MessageBubble key={greetingMessage.id} message={greetingMessage} />
            <li className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 sm:gap-3">
              {CATEGORIAS.map((c) => (
                <button
                  key={c.categoria}
                  type="button"
                  onClick={() => enviar(c.pregunta)}
                  className="overflow-hidden rounded-(--radius-xl) border border-(--color-border) p-3 text-left transition hover:-translate-y-0.5 hover:border-(--color-accent-2)/70"
                  style={fondoArte(c.categoria)}
                >
                  <img
                    src={`/art/${artePara(c.categoria).archivo}.webp`}
                    alt=""
                    className="mx-auto h-24 w-auto sm:h-28"
                  />
                  <span className="font-semibold text-(--color-ink)">{c.nombre}</span>
                </button>
              ))}
            </li>
          </>
        ) : null}
        {messages.map((message) => {
          const assistantText = textoDe(message);
          // While the model is still generating and hasn't written any text yet,
          // skip the (empty) streaming bubble entirely — the "Escribiendo…"
          // indicator already shows, so we avoid the look of two responses.
          // Detects the in-progress message either by a text part marked
          // "streaming" OR by it being the LAST message while `isLoading`.
          const isStreaming =
            message.parts.some(
              (p) => (p as { state?: string }).state === "streaming",
            ) ||
            (isLoading && message.id === messages[messages.length - 1]?.id);
          if (isStreaming && assistantText.length === 0) return null;
          const parsed = segmentos.get(message.id) ?? null;
          const hasProductSegments =
            parsed?.some((s) => s.kind === "product") ?? false;

          if (parsed && hasProductSegments) {
            const productSegments = parsed.filter((s) => s.kind === "product");
            let rank = 0;
            // Primero los productos y después la pregunta de cierre.
            const burbujas = (kind: "intro" | "close") =>
              parsed.map((seg, i) =>
                seg.kind === kind ? (
                  <MessageBubble
                    key={`${message.id}-${kind}-${i}`}
                    isLoading={isLoading}
                    message={{
                      id: `${message.id}-${kind}-${i}`,
                      role: "assistant",
                      parts: [{ type: "text", text: seg.text }],
                    }}
                  />
                ) : null,
              );
            return (
              <Fragment key={message.id}>
                {burbujas("intro")}
                <li className="w-full animate-fade-in">
                  <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                    {productSegments.map((seg) => {
                      rank += 1;
                      const product = conocidos.find((p) => p.id === seg.id);
                      if (!product) {
                        return (
                          <MessageBubble
                            key={`${message.id}-rec-unknown-${seg.id}`}
                            isLoading={isLoading}
                            message={{
                              id: `${message.id}-rec-unknown-${seg.id}`,
                              role: "assistant",
                              parts: [{ type: "text", text: seg.text }],
                            }}
                          />
                        );
                      }
                      return (
                        <li key={`${message.id}-rec-${seg.id}`} className="flex">
                          <ProductRecommendationCard
                            product={product}
                            rank={rank}
                            recommendation={seg.text}
                            onAddToCart={onAddToCart ? () => onAddToCart(product.id) : undefined}
                            enCarrito={enCarrito.has(product.id)}
                          />
                        </li>
                      );
                    })}
                  </ul>
                </li>
                {burbujas("close")}
              </Fragment>
            );
          }

          return (
            <MessageBubble
              key={message.id}
              message={message}
              isLoading={isLoading}
            />
          );
        })}
        {sinPresentar.length > 0 ? (
          <li className="animate-fade-in">
            <ProductsPanel products={sinPresentar} onAdd={onAddToCart} enCarrito={enCarrito} />
          </li>
        ) : null}
        {opciones.length > 0 ? (
          <li className="flex flex-wrap gap-2 pl-11" aria-label="Respuestas rápidas">
            {opciones.map((opcion) => (
              <button
                key={opcion}
                type="button"
                onClick={() => enviar(opcion)}
                className="inline-flex min-h-11 items-center rounded-full border border-(--color-accent-2) bg-(--color-accent-2)/20 px-4 text-[0.9375rem] font-semibold text-(--color-ink) transition hover:bg-(--color-accent-2)/40"
              >
                {opcion}
              </button>
            ))}
          </li>
        ) : null}
        {isLoading ? (
          <li
            role="status"
            aria-label="El asistente está escribiendo"
            className="flex items-center gap-2 self-start text-sm text-(--color-ink-muted)"
          >
            <AssistantAvatar />
            <span className="flex gap-1" aria-hidden="true">
              <span className="size-1.5 animate-shimmer rounded-full bg-(--color-accent) shadow-[0_0_8px_rgba(34,211,238,0.6)]" />
              <span
                className="size-1.5 animate-shimmer rounded-full bg-(--color-accent) shadow-[0_0_8px_rgba(34,211,238,0.6)]"
                style={{ animationDelay: "160ms" }}
              />
              <span
                className="size-1.5 animate-shimmer rounded-full bg-(--color-accent) shadow-[0_0_8px_rgba(34,211,238,0.6)]"
                style={{ animationDelay: "320ms" }}
              />
            </span>
            Escribiendo…
          </li>
        ) : null}
      </ol>

      <form
        onSubmit={handleSubmit}
        className="flex items-center gap-3 rounded-(--radius-lg) border border-(--color-border) bg-(--color-surface-raised) p-2 transition focus-within:border-(--color-accent)/50 focus-within:ring-2 focus-within:ring-(--color-accent)/50 focus-within:shadow-(--shadow-glow)"
      >
        <label htmlFor={labelId} className="sr-only">
          Escribe tu mensaje
        </label>
        <input
          id={labelId}
          ref={inputRef}
          name="message"
          type="text"
          autoComplete="off"
          required
          value={input}
          onChange={handleInputChange}
          placeholder="Pregunta por una categoría o un producto…"
          className="min-w-0 flex-1 rounded-(--radius-md) bg-transparent px-3 py-2 text-base text-(--color-ink) placeholder:text-(--color-ink-muted) focus:outline-none"
        />
        <button
          type="submit"
          className="accion inline-flex min-h-11 items-center gap-2 rounded-(--radius-md) px-4 font-semibold text-(--color-accent-ink) transition hover:brightness-110 active:scale-[.98] disabled:cursor-not-allowed disabled:opacity-50"
          disabled={!ready || isLoading}
        >
          Enviar
        </button>
      </form>

      {/* En pantallas angostas el carrito se abre desde esta barra. */}
      {unidades > 0 && onVerCarrito ? (
        <button
          type="button"
          onClick={onVerCarrito}
          className="accion flex min-h-14 items-center justify-between gap-3 rounded-(--radius-xl) px-4 font-bold text-(--color-accent-ink) shadow-(--shadow-glow) lg:hidden"
        >
          <span className="flex items-center gap-3">
            <span className="relative">
              <Icon name="carrito" className="size-7" />
              <span className="absolute -right-2.5 -top-2 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-[#c81e50] px-1 text-[0.8125rem] text-white">
                {unidades}
              </span>
            </span>
            Ver carrito
          </span>
          <span className="text-lg tabular-nums">{formatPrice(total)}</span>
        </button>
      ) : null}

      {error ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-(--radius-md) border border-(--color-danger)/40 bg-(--color-danger)/10 px-4 py-2 text-sm text-(--color-danger)"
        >
          <span>
            {error.message === RATE_LIMITED_ERROR ? RATE_LIMITED_ERROR : GENERIC_ERROR}
          </span>
          <button
            type="button"
            onClick={handleRetry}
            className="rounded-(--radius-md) border border-(--color-danger)/40 min-h-10 px-3 text-sm font-semibold text-(--color-danger) transition hover:bg-(--color-danger)/20"
          >
            Reintentar
          </button>
        </div>
      ) : null}
    </section>
  );
}

// ----------------------------------------------------------------------------
// ChatShell — outer: sidebar + active conversation state.
// ----------------------------------------------------------------------------

export interface ChatShellProps {
  initialGreeting?: string;
}

/** Same breakpoint as Tailwind's `md`. */
function isPhone(): boolean {
  return window.matchMedia?.("(max-width: 767px)").matches ?? false;
}

export function ChatShell({
  initialGreeting = DEFAULT_GREETING,
}: ChatShellProps) {
  // Every visit starts a new chat; the previous ones open from the sidebar.
  const [activeSessionId, setActiveSessionId] = useState<string | undefined>(
    () => crypto.randomUUID(),
  );
  const [conversations, setConversations] = useState<SidebarConversation[]>([]);
  const [collapsed, setCollapsed] = useState(false);
  // On phones the open sidebar covers the chat: start folded, and fold again
  // after picking a conversation. In an effect so the server HTML still matches;
  // until it runs, `data-arranque` folds it with CSS and the chat never jumps.
  const [arranque, setArranque] = useState(true);
  useEffect(() => {
    if (isPhone()) setCollapsed(true);
    setArranque(false);
  }, []);
  const [products, setProducts] = useState<Product[]>([]);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [carritoAbierto, setCarritoAbierto] = useState(false);
  const enviarRef = useRef<((texto: string) => void) | null>(null);

  // Cart revision guard — makes manual client cart mutations authoritative
  // over stale `data-cart` snapshots emitted by an in-flight assistant stream
  // (see the onFinish comment in `ChatConversation`). A manual mutation bumps
  // the revision; `capture()` snapshots it when a message is sent; onFinish
  // only applies its `data-cart` if the revision didn't change mid-stream.
  const cartRevisionRef = useRef(0);
  const cartRevisionAtSendRef = useRef(0);
  const cartRevisionGuard: CartRevisionGuard = {
    bump: () => {
      cartRevisionRef.current += 1;
    },
    capture: () => {
      cartRevisionAtSendRef.current = cartRevisionRef.current;
    },
    shouldApplyCart: () =>
      cartRevisionRef.current === cartRevisionAtSendRef.current,
  };

  // Load the device's conversation list from the server. Skipped under the
  // test runner so the component stays isolated from the global `fetch` mock
  // (which the ChatShell tests share with the /api/chat transport). Also
  // gated on a real device id and on a JSON content-type so a non-JSON
  // response (e.g. an SSE stream returned by a stray mock) never consumes a
  // body it shouldn't.
  async function refreshSessions() {
    if (process.env.NODE_ENV === "test") return;
    const deviceId = getDeviceId();
    if (!deviceId) return;
    try {
      const res = await fetch(`/api/sessions?device_id=${encodeURIComponent(deviceId)}`);
      if (!res.ok) return;
      const ct = res.headers.get("content-type") ?? "";
      if (!ct.includes("application/json")) return;
      const data = (await res.json()) as {
        conversations?: SidebarConversation[];
      };
      if (Array.isArray(data.conversations)) {
        setConversations(data.conversations);
      }
    } catch {
      // Sidebar is best-effort; ignore network failures.
    }
  }

  useEffect(() => {
    void refreshSessions();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function handleNewChat() {
    if (isPhone()) setCollapsed(true);
    const id = crypto.randomUUID();
    setActiveSessionId(id);
    setProducts([]);
    setCart([]);
    // Optimistic: prepend the new conversation so it appears instantly in
    // the sidebar before the server persists it (the row is created on the
    // first send). `refreshSessions` (via `onAfterSend`) replaces this
    // entry with the authoritative title once the first message lands.
    setConversations((prev) => [
      {
        id,
        title: "Nuevo chat",
        updatedAt: new Date().toISOString(),
        pinned: false,
      },
      ...prev,
    ]);
  }

  function handleSelect(id: string) {
    if (isPhone()) setCollapsed(true);
    setActiveSessionId(id);
    setProducts([]);
    setCart([]);
  }

  /**
   * Optimistic rename — update the sidebar title immediately, then PATCH
   * `/api/sessions`. On failure revert via `refreshSessions` (skipped under
   * the test runner); on success sync with the server's authoritative row.
   */
  async function handleRename(id: string, title: string) {
    const deviceId = getDeviceId();
    if (!deviceId) return;
    const prev = conversations;
    setConversations((list) =>
      list.map((c) => (c.id === id ? { ...c, title } : c)),
    );
    try {
      const res = await fetch("/api/sessions", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ session_id: id, device_id: deviceId, title }),
      });
      if (!res.ok) {
        refreshSessions();
        return;
      }
      const data = (await res.json()) as {
        ok?: boolean;
        session?: { id: string; title?: string; pinned?: boolean };
      };
      const saved = data?.session;
      if (data?.ok && saved?.id === id) {
        setConversations((list) =>
          list.map((c) =>
            c.id === id
              ? {
                  ...c,
                  title: saved.title ?? title,
                  pinned: saved.pinned ?? c.pinned,
                }
              : c,
          ),
        );
      }
    } catch {
      // Best-effort — restore the pre-edit snapshot on network failure.
      setConversations(prev);
    }
  }

  /**
   * Optimistic pin toggle — move the item in/out of "Fijados" immediately,
   * then PATCH `/api/sessions`. On failure revert via `refreshSessions`
   * (skipped under the test runner); on success sync with the server.
   */
  async function handleTogglePin(id: string, pinned: boolean) {
    const deviceId = getDeviceId();
    if (!deviceId) return;
    const prev = conversations;
    setConversations((list) =>
      list.map((c) => (c.id === id ? { ...c, pinned } : c)),
    );
    try {
      const res = await fetch("/api/sessions", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ session_id: id, device_id: deviceId, pinned }),
      });
      if (!res.ok) {
        refreshSessions();
        return;
      }
      const data = (await res.json()) as {
        ok?: boolean;
        session?: { id: string; title?: string; pinned?: boolean };
      };
      const saved = data?.session;
      if (data?.ok && saved?.id === id) {
        setConversations((list) =>
          list.map((c) =>
            c.id === id
              ? { ...c, pinned: saved.pinned ?? pinned }
              : c,
          ),
        );
      }
    } catch {
      // Best-effort — restore the pre-toggle snapshot on network failure.
      setConversations(prev);
    }
  }

  /**
   * Fast-path cart mutation — POSTs to `/api/cart` (no LLM round-trip) and
   * applies the returned cart to the panel. Guarded to the active session.
   */
  async function cartAction(
    action: "add" | "remove" | "clear",
    product_id?: number,
  ) {
    if (!activeSessionId) return;
    const deviceId = getDeviceId();
    if (!deviceId) return;
    cartRevisionGuard.bump();
    try {
      const res = await fetch("/api/cart", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          session_id: activeSessionId,
          device_id: deviceId,
          action,
          ...(product_id !== undefined ? { product_id } : {}),
        }),
      });
      if (!res.ok) return;
      const ct = res.headers.get("content-type") ?? "";
      if (!ct.includes("application/json")) return;
      const data = (await res.json()) as { cart?: CartItem[] };
      if (Array.isArray(data.cart)) {
        setCart(data.cart);
      }
    } catch {
      // Best-effort — a failed mutation leaves the panel unchanged.
    }
  }

  function addToCart(product_id: number) {
    void cartAction("add", product_id);
  }

  function removeFromCart(product_id: number) {
    void cartAction("remove", product_id);
  }

  function clearCart() {
    void cartAction("clear");
  }

  /**
   * Increment an item's quantity by one — POSTs to `/api/cart` with action
   * "increment" and `cantidad: 1`; the endpoint bumps the existing line. This
   * is DISTINCT from the idempotent `add` action used by the "Añadir al
   * carrito" button, which must never change an existing quantity. Guarded to
   * the active session.
   */
  function incrementCart(product_id: number) {
    if (!activeSessionId) return;
    const deviceId = getDeviceId();
    if (!deviceId) return;
    cartRevisionGuard.bump();
    void (async () => {
      try {
        const res = await fetch("/api/cart", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            session_id: activeSessionId,
            device_id: deviceId,
            action: "increment",
            product_id,
            cantidad: 1,
          }),
        });
        if (!res.ok) return;
        const ct = res.headers.get("content-type") ?? "";
        if (!ct.includes("application/json")) return;
        const data = (await res.json()) as { cart?: CartItem[] };
        if (Array.isArray(data.cart)) {
          setCart(data.cart);
        }
      } catch {
        // Best-effort — a failed mutation leaves the panel unchanged.
      }
    })();
  }

  /**
   * Decrement an item's quantity by one — POSTs to `/api/cart` with action
   * "set_quantity" and `cantidad: currentCantidad - 1`; the endpoint removes
   * the line when the target is <= 0. Guarded to the active session.
   */
  function decrementCart(product_id: number, currentCantidad: number) {
    if (!activeSessionId) return;
    const deviceId = getDeviceId();
    if (!deviceId) return;
    cartRevisionGuard.bump();
    void (async () => {
      try {
        const res = await fetch("/api/cart", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            session_id: activeSessionId,
            device_id: deviceId,
            action: "set_quantity",
            product_id,
            cantidad: currentCantidad - 1,
          }),
        });
        if (!res.ok) return;
        const ct = res.headers.get("content-type") ?? "";
        if (!ct.includes("application/json")) return;
        const data = (await res.json()) as { cart?: CartItem[] };
        if (Array.isArray(data.cart)) {
          setCart(data.cart);
        }
      } catch {
        // Best-effort — a failed mutation leaves the panel unchanged.
      }
    })();
  }

  return (
    <div data-arranque={arranque || undefined} className="fondo-chat flex h-dvh w-full overflow-hidden">
      <Sidebar
        conversations={conversations}
        activeId={activeSessionId ?? null}
        onSelect={handleSelect}
        onNewChat={handleNewChat}
        collapsed={collapsed}
        onToggleCollapse={() => setCollapsed((c) => !c)}
        onRename={handleRename}
        onTogglePin={handleTogglePin}
      />
      <main className="flex min-w-0 flex-1">
        <ChatConversation
          key={activeSessionId ?? "anon"}
          sessionId={activeSessionId}
          initialGreeting={initialGreeting}
          onAfterSend={refreshSessions}
          products={products}
          onProductsChange={setProducts}
          cart={cart}
          onCartChange={setCart}
          cartRevisionGuard={cartRevisionGuard}
          onAddToCart={addToCart}
          onVerCarrito={() => setCarritoAbierto(true)}
          enviarRef={enviarRef}
        />
        <CartPanel
          cart={cart}
          removeFromCart={removeFromCart}
          clearCart={clearCart}
          onIncrement={incrementCart}
          onDecrement={decrementCart}
          onPagar={() => {
            setCarritoAbierto(false);
            enviarRef.current?.("Quiero finalizar la compra de mi carrito");
          }}
          abierto={carritoAbierto}
          onCerrar={() => setCarritoAbierto(false)}
        />
      </main>
    </div>
  );
}

export default ChatShell;
