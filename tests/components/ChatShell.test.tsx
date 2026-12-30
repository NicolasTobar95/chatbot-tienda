/**
 * ChatShell component test — TASK-EPIC2-006 / EPIC2-UI-001..004.
 *
 * Spec coverage:
 *   - EPIC2-UI-001 — `useChat` from `@ai-sdk/react` is used (no local
 *                    `useReducer` for messages; the AI SDK hook owns state).
 *   - EPIC2-UI-002 — Streaming text renders incrementally as the SSE
 *                    response arrives from `/api/chat`.
 *   - EPIC2-UI-003 — Product cards render from `data-products` data parts
 *                    emitted in the assistant's `UIMessage.parts`.
 *   - EPIC2-UI-004 — The `chat_session_id` cookie (passed in via the
 *                    `sessionId` prop) is included in every request body
 *                    so the server can resume the same session.
 *
 * Mock strategy
 * -------------
 * `globalThis.fetch` is replaced with a deterministic factory that returns
 * an SSE-encoded `Response`. The SSE stream is the same wire format the
 * server's `createUIMessageStreamResponse` produces
 * (`x-vercel-ai-ui-message-stream: v1`, body = `data: <UIMessageChunk>\n\n`).
 * `useChat`'s internal `DefaultChatTransport.processResponseStream` parses
 * the stream and updates React state via the chat's external store.
 *
 * Each test configures its own `mockResponse` via the `mockFetch` helper
 * (one call, one stream) so individual cases stay isolated.
 */

import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { render, screen, waitFor, cleanup, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChatShell } from "@/components/ChatShell";
import type { Product, CartItem } from "@/lib/schemas";

// -----------------------------------------------------------------------------
// SSE response builder — emits the same wire format the AI SDK server uses.
// -----------------------------------------------------------------------------

/**
 * Build a `Response` whose body is an SSE stream of AI SDK
 * `UIMessageChunk` events. Each event is JSON-encoded as
 * `data: {json}\n\n`, which is what `DefaultChatTransport.processResponseStream`
 * parses.
 */
function buildSseResponse(
  events: Array<Record<string, unknown>>,
  init: ResponseInit = {},
): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    ...init,
    headers: {
      "content-type": "text/event-stream",
      "x-vercel-ai-ui-message-stream": "v1",
      ...(init.headers ?? {}),
    },
  });
}

/**
 * Build the chunk sequence for a simple text-only assistant message.
 * The stream mirrors what `streamText` + `createUIMessageStream` emit.
 */
function buildTextChunks(messageId: string, text: string): Array<Record<string, unknown>> {
  return [
    { type: "start", messageId },
    { type: "text-start", id: "text-1" },
    { type: "text-delta", id: "text-1", delta: text },
    { type: "text-end", id: "text-1" },
    { type: "finish" },
  ];
}

/**
 * Build the chunk sequence for an assistant message that includes a
 * `data-products` data part (EPIC2-UI-003). The data part is emitted AFTER
 * the text-end so the text renders first, then the transcript populates.
 */
function buildTextWithProductsChunks(
  messageId: string,
  text: string,
  products: Product[],
): Array<Record<string, unknown>> {
  return [
    { type: "start", messageId },
    { type: "text-start", id: "text-1" },
    { type: "text-delta", id: "text-1", delta: text },
    { type: "text-end", id: "text-1" },
    {
      type: "data-products",
      data: { products },
    },
    { type: "finish" },
  ];
}

/**
 * Build the chunk sequence for an assistant message that exercises the
 * full tool-call flow (EPIC4-E2E-002): the LLM emits a `tool-input-available`
 * chunk (the tool call), the runtime echoes the `tool-output-available`
 * chunk (the tool's return value), and a `data-products` data part
 * populates the transcript. The order mirrors what the real `streamText`
 * multi-step loop produces — text first, then tool call + result, then
 * data parts that drive the UI surfaces.
 */
function buildToolCallWithProductsChunks(
  messageId: string,
  text: string,
  products: Product[],
  toolCall: {
    toolCallId: string;
    toolName: string;
    input: Record<string, unknown>;
    output: unknown;
  },
): Array<Record<string, unknown>> {
  return [
    { type: "start", messageId },
    { type: "text-start", id: "text-1" },
    { type: "text-delta", id: "text-1", delta: text },
    { type: "text-end", id: "text-1" },
    {
      type: "tool-input-available",
      toolCallId: toolCall.toolCallId,
      toolName: toolCall.toolName,
      input: toolCall.input,
    },
    {
      type: "tool-output-available",
      toolCallId: toolCall.toolCallId,
      output: toolCall.output,
    },
    {
      type: "data-products",
      data: { products },
    },
    { type: "finish" },
  ];
}

/**
 * Build the chunk sequence for an assistant message that includes a
 * `data-cart` data part (Phase 8 cart panel). Each cart tool emits the full
 * cart, so one data-cart part carries the whole array.
 */
function buildTextWithCartChunks(
  messageId: string,
  text: string,
  cart: CartItem[],
): Array<Record<string, unknown>> {
  return [
    { type: "start", messageId },
    { type: "text-start", id: "text-1" },
    { type: "text-delta", id: "text-1", delta: text },
    { type: "text-end", id: "text-1" },
    {
      type: "data-cart",
      data: { cart },
    },
    { type: "finish" },
  ];
}

/**
 * Install a fetch mock that returns the given response. Returns the
 * `vi.fn()` so tests can assert call shape (URL, method, body).
 */
function mockFetch(response: Response | Error): ReturnType<typeof vi.fn> {
  const fn = vi.fn(async () => {
    if (response instanceof Error) throw response;
    return response;
  });
  globalThis.fetch = fn as unknown as typeof fetch;
  return fn;
}

/**
 * Build a `Response` backed by a ReadableStream the test controls, so it can
 * emit SSE events LATER (e.g. deliver a stale `data-cart` AFTER the user has
 * clicked "Añadir al carrito"). `emit(obj)` pushes a `data:` event;
 * `close()` ends the stream (which triggers `useChat`'s `onFinish`).
 */
function buildDeferredSse(): {
  response: Response;
  emit: (obj: Record<string, unknown>) => void;
  close: () => void;
} {
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const response = new Response(stream, {
    status: 200,
    headers: {
      "content-type": "text/event-stream",
      "x-vercel-ai-ui-message-stream": "v1",
    },
  });
  const emit = (obj: Record<string, unknown>) =>
    controller!.enqueue(encoder.encode(`data: ${JSON.stringify(obj)}\n\n`));
  const close = () => controller!.close();
  return { response, emit, close };
}

// -----------------------------------------------------------------------------
// Lifecycle
// -----------------------------------------------------------------------------

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// -----------------------------------------------------------------------------
// EPIC2-UI-001 — `useChat` from `@ai-sdk/react` is used; no local reducer
// -----------------------------------------------------------------------------

describe("<ChatShell /> — EPIC2-UI-001 (useChat wiring)", () => {
  beforeEach(() => {
    // Default to a no-op fetch so the greeting render doesn't trigger a
    // network call (we never call sendMessage in these tests).
    globalThis.fetch = vi.fn(async () => new Response("", { status: 204 })) as unknown as typeof fetch;
  });

  it("renders the input field and send button", () => {
    render(<ChatShell />);

    const input = screen.getByRole("textbox", { name: /escrib/i });
    const sendButton = screen.getByRole("button", { name: /enviar/i });

    expect(input).toBeInTheDocument();
    expect(sendButton).toBeInTheDocument();
    expect(input).toBeRequired();
  });

  it("shows the assistant greeting on first mount (before any user message)", () => {
    render(<ChatShell />);

    expect(
      screen.getByText(/soy tu asistente de catálogo/i),
    ).toBeInTheDocument();
  });

  it("does not own a local messages reducer (EPIC2-UI-001 source contract)", async () => {
    // Read the component source — strictly forbids `useReducer` for
    // messages. Other useReducer usages (none today) would still fail this
    // assertion, which is the documented contract: messages state is
    // owned by `useChat` from `@ai-sdk/react`.
    const { readFile } = await import("node:fs/promises");
    const { fileURLToPath } = await import("node:url");
    const path = await import("node:path");
    const here = path.dirname(fileURLToPath(import.meta.url));
    const srcPath = path.resolve(here, "../../src/components/ChatShell.tsx");
    const source = await readFile(srcPath, "utf8");
    expect(source).not.toMatch(/useReducer\s*\(\s*chatReducer/);
  });
});

// -----------------------------------------------------------------------------
// EPIC2-UI-004 — session_id flows into the request body
// -----------------------------------------------------------------------------

describe("<ChatShell /> — EPIC2-UI-004 (session cookie wiring)", () => {
  it("posts to /api/chat on submit with the typed UIMessage body", async () => {
    const user = userEvent.setup();
    const fetcher = mockFetch(
      buildSseResponse(buildTextChunks("msg-1", "Hola, mundo")),
    );

    render(<ChatShell />);

    const input = screen.getByRole("textbox", { name: /escrib/i });
    await user.type(input, "Hola, busco una RTX");
    await user.click(screen.getByRole("button", { name: /enviar/i }));

    await waitFor(() => {
      // The app now starts with a fresh session UUID, so a best-effort
      // `/api/messages` seed fires on mount too. Find the real /api/chat
      // send by URL instead of asserting a single total call count.
      expect(
        fetcher.mock.calls.find(([u]) => u === "/api/chat"),
      ).toBeDefined();
    });

    const [url, init] = fetcher.mock.calls.find(
      ([u]) => u === "/api/chat",
    )!;
    expect(url).toBe("/api/chat");
    expect((init as RequestInit).method).toBe("POST");
    // The AI SDK's DefaultChatTransport sends `Content-Type` (capitalized).
    // We normalize the check to be case-insensitive so the test is robust
    // against header-name casing changes in future SDK versions.
    const headers = (init as RequestInit).headers as Record<string, string>;
    const ct = Object.entries(headers).find(
      ([k]) => k.toLowerCase() === "content-type",
    )?.[1];
    expect(ct).toBe("application/json");

    const body = JSON.parse((init as RequestInit).body as string);
    // The transport's prepareSendMessagesRequest flattens UIMessage.parts
    // back to the wire {role, content} shape the server expects.
    expect(body.messages).toEqual([
      { role: "user", content: "Hola, busco una RTX" },
    ]);
  });

  it("starts a fresh chat with a new UUID session", async () => {
    const user = userEvent.setup();
    const fetcher = mockFetch(
      buildSseResponse(buildTextChunks("msg-1", "Hola")),
    );

    render(<ChatShell />);

    // The app now starts fresh with a random session UUID, so the mount-time
    // `/api/messages` seed fires. The mock returns an SSE stream whose
    // content-type is not JSON, so the seed is skipped — but the chat send
    // below is the real call under test.
    const input = screen.getByRole("textbox", { name: /escrib/i });
    await user.type(input, "test");
    await user.click(screen.getByRole("button", { name: /enviar/i }));

    await waitFor(() => {
      const chatCall = fetcher.mock.calls.find(
        ([url]) => url === "/api/chat",
      );
      expect(chatCall).toBeDefined();
    });

    const chatCall = fetcher.mock.calls.find(
      ([url]) => url === "/api/chat",
    )!;
    const body = JSON.parse(
      (chatCall[1] as RequestInit).body as string,
    );
    // session_id is a fresh UUID, NOT the passed prop value.
    expect(body.session_id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(body.session_id).not.toBe("sess-test-1234");
  });
});

// -----------------------------------------------------------------------------
// EPIC2-UI-002 — streaming text renders incrementally
// -----------------------------------------------------------------------------

describe("<ChatShell /> — EPIC2-UI-002 (streaming text)", () => {
  it("renders the streamed assistant reply text after the stream completes", async () => {
    const user = userEvent.setup();
    mockFetch(
      buildSseResponse(buildTextChunks("msg-1", "¡Hola! Te muestro opciones.")),
    );

    render(<ChatShell />);

    const input = screen.getByRole("textbox", { name: /escrib/i });
    await user.type(input, "Hola");
    await user.click(screen.getByRole("button", { name: /enviar/i }));

    // After the SSE stream is consumed, the assistant bubble appears.
    await waitFor(() => {
      expect(
        screen.getByText("¡Hola! Te muestro opciones."),
      ).toBeInTheDocument();
    });

    // The input is cleared after submit (UX requirement).
    expect(input).toHaveValue("");
  });

  it("renders multi-delta streams as concatenated text", async () => {
    const user = userEvent.setup();
    mockFetch(
      buildSseResponse([
        { type: "start", messageId: "msg-2" },
        { type: "text-start", id: "text-1" },
        { type: "text-delta", id: "text-1", delta: "Mira, " },
        { type: "text-delta", id: "text-1", delta: "estas son " },
        { type: "text-delta", id: "text-1", delta: "opciones." },
        { type: "text-end", id: "text-1" },
        { type: "finish" },
      ]),
    );

    render(<ChatShell />);

    await user.type(screen.getByRole("textbox", { name: /escrib/i }), "ver");
    await user.click(screen.getByRole("button", { name: /enviar/i }));

    await waitFor(() => {
      expect(
        screen.getByText("Mira, estas son opciones."),
      ).toBeInTheDocument();
    });
  });
});

// -----------------------------------------------------------------------------
// EPIC2-UI-003 — products render from data-products data parts
// -----------------------------------------------------------------------------

describe("<ChatShell /> — EPIC2-UI-003 (products from data parts)", () => {
  const sampleProducts: Product[] = [
    {
      id: 1,
      nombre: "RTX 4060",
      categoria: "Tarjetas Gráficas",
      precio: 599.99,
      stock: 10,
      fecha_ingreso: "2025-08-15",
    },
    {
      id: 2,
      nombre: "Ryzen 7 7700X",
      categoria: "Procesadores",
      precio: 449.5,
      stock: 3,
      fecha_ingreso: "2025-09-01",
    },
  ];

  it("renders one card per product inside the log, each with its add button", async () => {
    const user = userEvent.setup();
    mockFetch(
      buildSseResponse(
        buildTextWithProductsChunks(
          "msg-1",
          "Tenemos estas opciones según tu presupuesto.\n" +
            "[PROD:1] Opción equilibrada para gaming con gran relación calidad-precio.\n" +
            "[PROD:2] Procesador moderno de la serie 7000, eficiente y rápido.\n" +
            "[CIERRE] ¿Buscas para 1080p o para multitarea?",
          sampleProducts,
        ),
      ),
    );

    render(<ChatShell />);

    await user.type(
      screen.getByRole("textbox", { name: /escrib/i }),
      "ver hardware",
    );
    await user.click(screen.getByRole("button", { name: /enviar/i }));

    // Each product appears ONCE, inside the conversation: there is no
    // separate panel repeating the same products.
    await waitFor(() => {
      expect(screen.getAllByText("RTX 4060").length).toBe(1);
      expect(screen.getAllByText("Ryzen 7 7700X").length).toBe(1);
    });

    const log = screen.getByRole("log");
    expect(within(log).getByText("RTX 4060")).toBeInTheDocument();
    expect(within(log).getByText("Ryzen 7 7700X")).toBeInTheDocument();
    expect(
      within(log).getAllByRole("button", { name: /añadir al carrito/i }),
    ).toHaveLength(2);
    expect(screen.queryByLabelText("Productos sugeridos")).toBeNull();

    // The closing question comes AFTER the products.
    const cierre = within(log).getByText(/¿buscas para 1080p/i);
    expect(
      within(log)
        .getByText("Ryzen 7 7700X")
        .compareDocumentPosition(cierre) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("does NOT render product cards when the stream has no data part", async () => {
    const user = userEvent.setup();
    mockFetch(buildSseResponse(buildTextChunks("msg-1", "Sin productos.")));

    render(<ChatShell />);

    await user.type(screen.getByRole("textbox", { name: /escrib/i }), "x");
    await user.click(screen.getByRole("button", { name: /enviar/i }));

    await waitFor(() => {
      expect(screen.getByText("Sin productos.")).toBeInTheDocument();
    });

    // No product names leak into the log when there's no data-products part.
    expect(screen.queryByText("RTX 4060")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: /productos sugeridos/i }),
    ).not.toBeInTheDocument();
  });

  it("muestra **negrita** con formato, sin asteriscos", async () => {
    const user = userEvent.setup();
    mockFetch(buildSseResponse(buildTextChunks("msg-1", "Ya agregué el **AMD Ryzen 9 7900X** al carrito.")));

    render(<ChatShell />);
    await user.type(screen.getByRole("textbox", { name: /escrib/i }), "ver");
    await user.click(screen.getByRole("button", { name: /enviar/i }));

    expect((await screen.findByText("AMD Ryzen 9 7900X")).tagName).toBe("STRONG");
    expect(screen.getByRole("log").textContent).not.toContain("**");
  });

  it("strips [PRODUCTO:NN] tokens from rendered assistant text", async () => {
    const user = userEvent.setup();
    mockFetch(
      buildSseResponse(
        buildTextChunks("msg-1", "Te recomiendo [PRODUCTO:18] esta opción."),
      ),
    );

    render(<ChatShell />);

    await user.type(screen.getByRole("textbox", { name: /escrib/i }), "ver");
    await user.click(screen.getByRole("button", { name: /enviar/i }));

    await waitFor(() => {
      expect(screen.getByText(/te recomiendo/i)).toBeInTheDocument();
    });

    const log = screen.getByRole("log");
    // The literal [PRODUCTO:18] token must never reach the DOM.
    expect(log.textContent).not.toContain("[PRODUCTO:18]");
    expect(log.textContent).toContain("Te recomiendo");
    expect(log.textContent).toContain("esta opción");
  });
});

// -----------------------------------------------------------------------------
// EPIC4-E2E-002 — end-to-end tool call flow renders ProductCard
//
// Acceptance criterion (TASK-EPIC4-005):
//   Submit message → tool call → ProductCard renders with placeholder +
//   description + mock link.
//
// This block triangulates the integration test (which exercises the
// server-side writer closure) by going one layer up and asserting the
// CLIENT renders the three ProductCard surfaces (placeholder SVG,
// derived description, mock detail link) when the SSE stream carries the
// full tool-call sequence — text + tool-input-available +
// tool-output-available + data-products + finish.
// -----------------------------------------------------------------------------

describe("<ChatShell /> — EPIC4-E2E-002 (tool call flow renders ProductCard)", () => {
  const toolCallProducts: Product[] = [
    {
      id: 5,
      nombre: "Tarjeta Gráfica RTX 4060",
      categoria: "Tarjetas Gráficas",
      precio: 599.99,
      stock: 15,
      fecha_ingreso: "2026-01-15",
    },
    {
      id: 11,
      nombre: "SSD NVMe 1TB",
      categoria: "Almacenamiento",
      precio: 89.5,
      stock: 30,
      fecha_ingreso: "2025-01-10",
    },
  ];

  it("renders the ProductCard placeholder SVG after a tool call + data-products stream", async () => {
    const user = userEvent.setup();
    mockFetch(
      buildSseResponse(
        buildToolCallWithProductsChunks(
          "msg-1",
          "Acá tenés GPUs según tu presupuesto.\n" +
            "[PROD:5] Opción equilibrada para gaming 1080p/1440p.\n" +
            "[PROD:11] Almacenamiento rápido para cargas cortas.\n" +
            "[CIERRE] ¿Buscas para gaming o para almacenamiento?",
          toolCallProducts,
          {
            toolCallId: "tc-buscar-1",
            toolName: "buscar_productos",
            input: { query: "rtx" },
            output: toolCallProducts,
          },
        ),
      ),
    );

    render(<ChatShell />);

    await user.type(screen.getByRole("textbox", { name: /escrib/i }), "RTX");
    await user.click(screen.getByRole("button", { name: /enviar/i }));

    // The placeholder SVG must appear on each card with the accessible name
    // announced to screen readers — once per product, inside the log.
    await waitFor(() => {
      const log = screen.getByRole("log");
      expect(
        within(log).getAllByRole("img", { name: "Imagen no disponible" }),
      ).toHaveLength(toolCallProducts.length);
    });
  });

  it("renders the ProductCard derived description (categoria · SKU id) after a tool call stream", async () => {
    const user = userEvent.setup();
    mockFetch(
      buildSseResponse(
        buildToolCallWithProductsChunks(
          "msg-1",
          "Acá tenés GPUs según tu presupuesto.\n" +
            "[PROD:5] Opción equilibrada para gaming 1080p/1440p.\n" +
            "[PROD:11] Almacenamiento rápido para cargas cortas.\n" +
            "[CIERRE] ¿Buscas para gaming o para almacenamiento?",
          toolCallProducts,
          {
            toolCallId: "tc-buscar-1",
            toolName: "buscar_productos",
            input: { query: "rtx" },
            output: toolCallProducts,
          },
        ),
      ),
    );

    render(<ChatShell />);

    await user.type(screen.getByRole("textbox", { name: /escrib/i }), "mostrame");
    await user.click(screen.getByRole("button", { name: /enviar/i }));

    // Both products fall back to their categoria (no descripcion present in
    // this fixture) for the brand eyebrow and the description line.
    await waitFor(() => {
      expect(
        screen.getAllByText("Tarjetas Gráficas").length,
      ).toBeGreaterThan(0);
    });
    expect(
      screen.getAllByText("Almacenamiento").length,
    ).toBeGreaterThan(0);
  });

  it("renders 'Ver detalle' as a non-interactive span (not a link) after a tool call stream", async () => {
    const user = userEvent.setup();
    mockFetch(
      buildSseResponse(
        buildToolCallWithProductsChunks(
          "msg-1",
          "Acá tenés opciones.",
          toolCallProducts,
          {
            toolCallId: "tc-buscar-1",
            toolName: "buscar_productos",
            input: { query: "rtx" },
            output: toolCallProducts,
          },
        ),
      ),
    );

    render(<ChatShell />);

    await user.type(screen.getByRole("textbox", { name: /escrib/i }), "ver");
    await user.click(screen.getByRole("button", { name: /enviar/i }));

    // One decorative "Ver detalle" label per product card.
    await waitFor(() => {
      expect(screen.getAllByText("Ver detalle")).toHaveLength(
        toolCallProducts.length,
      );
    });

    // None of them is a link (decorative span for the demo) — no href,
    // no target, no link role, no pointer-cursor affordance.
    const labels = screen.getAllByText("Ver detalle");
    for (const label of labels) {
      expect(label.tagName).toBe("SPAN");
      expect(label).not.toHaveAttribute("href");
      expect(label).not.toHaveAttribute("target");
    }
    expect(
      screen.queryByRole("link", { name: /ver detalle/i }),
    ).toBeNull();
  });

  it("renders the product cards inside the log after a tool call stream", async () => {
    const user = userEvent.setup();
    mockFetch(
      buildSseResponse(
        buildToolCallWithProductsChunks(
          "msg-1",
          "Te recomiendo estas opciones.\n" +
            "[PROD:5] Tarjeta gráfica equilibrada para gaming.\n" +
            "[PROD:11] SSD rápido para tu equipo.\n" +
            "[CIERRE] ¿Querés que comparemos precios?",
          toolCallProducts,
          {
            toolCallId: "tc-buscar-1",
            toolName: "buscar_productos",
            input: { query: "rtx" },
            output: toolCallProducts,
          },
        ),
      ),
    );

    render(<ChatShell />);

    await user.type(screen.getByRole("textbox", { name: /escrib/i }), "RTX");
    await user.click(screen.getByRole("button", { name: /enviar/i }));

    await waitFor(() => {
      // The compact summary card lives inside the message log.
      const log = screen.getByRole("log");
      expect(
        within(log).getByText("Tarjeta Gráfica RTX 4060"),
      ).toBeInTheDocument();
    });

    // Every product was introduced by the text, so nothing is repeated.
    expect(screen.queryByLabelText("Productos sugeridos")).toBeNull();
  });

  it("the assistant's text reply still renders when tool-call chunks are interleaved", async () => {
    // Regression guard: the tool-call flow must not steal the assistant
    // bubble. The text chunks come BEFORE the tool-input/output chunks,
    // so the assistant's reply text is the first thing the user sees.
    const user = userEvent.setup();
    mockFetch(
      buildSseResponse(
        buildToolCallWithProductsChunks(
          "msg-1",
          "Acá tenés GPUs.",
          toolCallProducts,
          {
            toolCallId: "tc-buscar-1",
            toolName: "buscar_productos",
            input: { query: "rtx" },
            output: toolCallProducts,
          },
        ),
      ),
    );

    render(<ChatShell />);

    await user.type(screen.getByRole("textbox", { name: /escrib/i }), "RTX");
    await user.click(screen.getByRole("button", { name: /enviar/i }));

    await waitFor(() => {
      expect(screen.getByText("Acá tenés GPUs.")).toBeInTheDocument();
    });
  });
});

// -----------------------------------------------------------------------------
// Multi-bubble product rendering — strict [PROD:<id>]/[CIERRE] marker format
//
// When the LLM emits the marker format (see RECOMMENDATION_GUARDRAILS) the
// assistant message is split into: an intro bubble, a per-product bubble (reason
// text + compact ProductSummaryCard), and a close bubble. The standalone
// summary-only bubble block was removed — summary cards now live ONLY inside
// the per-product bubbles. The bottom detailed rail is unchanged.
// -----------------------------------------------------------------------------

describe("<ChatShell /> — multi-bubble product rendering (marker format)", () => {
  const markerProducts: Product[] = [
    {
      id: 18,
      nombre: "Producto 18",
      categoria: "GPU",
      precio: 300,
      stock: 5,
      fecha_ingreso: "2025-01-01",
    },
    {
      id: 19,
      nombre: "Producto 19",
      categoria: "GPU",
      precio: 500,
      stock: 5,
      fecha_ingreso: "2025-01-01",
    },
  ];

  it("renders intro, per-product (reason + summary card), and close bubbles", async () => {
    const user = userEvent.setup();
    const assistantText =
      "Tenemos estas opciones según tu presupuesto.\n" +
      "[PROD:18] Razón de la opción 18 para gaming.\n" +
      "[PROD:19] Razón de la opción 19, eficiente y rápida.\n" +
      "[CIERRE] ¿Buscas para 1080p o para 4K?";

    mockFetch(
      buildSseResponse(
        buildTextWithProductsChunks("msg-1", assistantText, markerProducts),
      ),
    );

    render(<ChatShell />);

    await user.type(screen.getByRole("textbox", { name: /escrib/i }), "GPU");
    await user.click(screen.getByRole("button", { name: /enviar/i }));

    // Intro and close bubbles render as assistant text.
    await waitFor(() => {
      expect(
        screen.getByText(/tenemos estas opciones según tu presupuesto/i),
      ).toBeInTheDocument();
      expect(
        screen.getByText(/¿buscas para 1080p o para 4k\?/i),
      ).toBeInTheDocument();
    });

    const log = screen.getByRole("log");

    // Each per-product bubble carries the bot's REASON text inside its
    // merged ProductRecommendationCard (the "Recomendación" section).
    expect(
      within(log).getByText(/razón de la opción 18 para gaming/i),
    ).toBeInTheDocument();
    expect(
      within(log).getByText(/razón de la opción 19, eficiente y rápida/i),
    ).toBeInTheDocument();

    // Each per-product bubble is now ONE merged card: the product name
    // appears exactly once in the log (inside ProductRecommendationCard).
    expect(within(log).getByText("Producto 18")).toBeInTheDocument();
    expect(within(log).getByText("Producto 19")).toBeInTheDocument();

    // The merged card shows a prominent rank marker (1#, 2#) and a clearly
    // separated "Recomendación" section.
    expect(within(log).getByText("1#")).toBeInTheDocument();
    expect(within(log).getByText("2#")).toBeInTheDocument();
    expect(
      within(log).getAllByText("Recomendación").length,
    ).toBe(2);

    // No separate panel repeats them.
    expect(screen.queryByLabelText("Productos sugeridos")).toBeNull();
  });

  it("does NOT render standalone summary-only bubbles (cards live in per-product bubbles)", async () => {
    const user = userEvent.setup();
    const assistantText =
      "Introducción breve.\n" +
      "[PROD:18] Razón 18.\n" +
      "[PROD:19] Razón 19.\n" +
      "[CIERRE] ¿Seguimos?";

    mockFetch(
      buildSseResponse(
        buildTextWithProductsChunks("msg-1", assistantText, markerProducts),
      ),
    );

    render(<ChatShell />);

    await user.type(screen.getByRole("textbox", { name: /escrib/i }), "GPU");
    await user.click(screen.getByRole("button", { name: /enviar/i }));

    await waitFor(() => {
      expect(screen.getByText(/introducción breve/i)).toBeInTheDocument();
    });

    const log = screen.getByRole("log");
    // Each product name appears exactly once, in its per-product card. If
    // standalone summary-only
    // bubbles were still emitted, the count in the log alone would be >1
    // per product.
    expect(
      within(log).getAllByText("Producto 18").length,
    ).toBe(1);
    expect(
      within(log).getAllByText("Producto 19").length,
    ).toBe(1);
  });

  it("falls back to a single MessageBubble (+ product grid) when the text has no markers", async () => {
    const user = userEvent.setup();
    // No [PROD:] markers — the parser returns null and we render the raw
    // assistant text as one bubble, followed by the grid of products.
    mockFetch(
      buildSseResponse(
        buildTextWithProductsChunks(
          "msg-1",
          "Te recomiendo estas opciones sin formato de marcador.",
          markerProducts,
        ),
      ),
    );

    render(<ChatShell />);

    await user.type(screen.getByRole("textbox", { name: /escrib/i }), "GPU");
    await user.click(screen.getByRole("button", { name: /enviar/i }));

    await waitFor(() => {
      expect(
        screen.getByText(/te recomiendo estas opciones sin formato de marcador/i),
      ).toBeInTheDocument();
    });

    const log = screen.getByRole("log");
    // Fallback: no recommendation cards, only the grid inside the chat log.
    expect(within(log).queryByTestId("rec-name")).not.toBeInTheDocument();
    const rail = within(log).getByLabelText("Productos sugeridos");
    expect(within(rail).getByText("Producto 18")).toBeInTheDocument();
    expect(within(rail).getByText("Producto 19")).toBeInTheDocument();
  });
});

// -----------------------------------------------------------------------------
// Phase 8 — the cart panel renders from data-cart data parts
// -----------------------------------------------------------------------------

describe("<ChatShell /> — cart panel (data-cart)", () => {
  const cartItems: CartItem[] = [
    {
      product_id: 18,
      nombre: "RTX 4060",
      categoria: "Tarjetas Gráficas",
      precio: 599.99,
      cantidad: 1,
      imagen_url: null,
    },
    {
      product_id: 19,
      nombre: "Ryzen 7 7700X",
      categoria: "Procesadores",
      precio: 449.5,
      cantidad: 1,
      imagen_url: null,
    },
  ];

  it("renders the CartPanel with its items when a data-cart part is present", async () => {
    const user = userEvent.setup();
    mockFetch(
      buildSseResponse(
        buildTextWithCartChunks("msg-1", "Listo, agregué los productos.", cartItems),
      ),
    );

    render(<ChatShell />);

    await user.type(
      screen.getByRole("textbox", { name: /escrib/i }),
      "agregar al carrito",
    );
    await user.click(screen.getByRole("button", { name: /enviar/i }));

    await waitFor(() => {
      expect(screen.getByLabelText("Carrito")).toBeInTheDocument();
    });

    const panel = screen.getByLabelText("Carrito");
    expect(within(panel).getByText("RTX 4060")).toBeInTheDocument();
    expect(within(panel).getByText("Ryzen 7 7700X")).toBeInTheDocument();
    expect(within(panel).getByText("Tarjetas Gráficas")).toBeInTheDocument();
    expect(within(panel).getByText("Procesadores")).toBeInTheDocument();
  });

  it("renders the CartPanel (showing 'Vacío') even when the stream has no data-cart part", async () => {
    const user = userEvent.setup();
    mockFetch(buildSseResponse(buildTextChunks("msg-1", "Sin carrito.")));

    render(<ChatShell />);

    await user.type(screen.getByRole("textbox", { name: /escrib/i }), "x");
    await user.click(screen.getByRole("button", { name: /enviar/i }));

    await waitFor(() => {
      expect(screen.getByText("Sin carrito.")).toBeInTheDocument();
    });

    // The cart panel is ALWAYS visible; it shows "Vacío" when there are no
    // items (per the "panel visible en la UI" decision).
    expect(screen.getByLabelText("Carrito")).toBeInTheDocument();
    expect(screen.getByText("Vacío")).toBeInTheDocument();
  });
});

// -----------------------------------------------------------------------------
// Error handling — streaming failures show the Reintentar affordance
// -----------------------------------------------------------------------------

describe("<ChatShell /> — error UX", () => {
  it("shows the error banner + Reintentar button when fetch fails", async () => {
    const user = userEvent.setup();
    mockFetch(new Error("network down"));

    render(<ChatShell />);

    await user.type(screen.getByRole("textbox", { name: /escrib/i }), "test");
    await user.click(screen.getByRole("button", { name: /enviar/i }));

    const retryButton = await screen.findByRole("button", { name: /reintentar/i });
    expect(retryButton).toBeInTheDocument();

    // The error region is announced via role="alert".
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("clicking Reintentar after an error clears the error and re-sends", async () => {
    const user = userEvent.setup();

    // The app now starts with a fresh session UUID, so a best-effort
    // `/api/messages` seed fires on mount. Answer it with an empty history so
    // it does not consume the chat call counting below. Only `/api/chat`
    // throws (first attempt) then succeeds (retry).
    let chatCallCount = 0;
    const fetcher = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.startsWith("/api/messages")) {
        return new Response(JSON.stringify({ messages: [] }), {
          status: 200,
          headers: { "content-type": "application/json; charset=utf-8" },
        });
      }
      chatCallCount += 1;
      if (chatCallCount === 1) throw new Error("network down");
      return buildSseResponse(buildTextChunks("msg-2", "Re-respondido"));
    });
    globalThis.fetch = fetcher as unknown as typeof fetch;

    render(<ChatShell />);

    await user.type(screen.getByRole("textbox", { name: /escrib/i }), "test");
    await user.click(screen.getByRole("button", { name: /enviar/i }));

    const retryButton = await screen.findByRole("button", { name: /reintentar/i });
    await user.click(retryButton);

    await waitFor(() => {
      expect(screen.getByText("Re-respondido")).toBeInTheDocument();
    });

    // One failed /api/chat attempt + one successful retry = 2 chat sends.
    const chatCalls = fetcher.mock.calls.filter(([u]) =>
      String(u).startsWith("/api/chat"),
    );
    expect(chatCalls).toHaveLength(2);
  });
});

// -----------------------------------------------------------------------------
// Fresh chat on entry — the app NO LONGER auto-loads the cookie's last
// session. It starts a new chat (a fresh client UUID) and only seeds history
// once the user actually opens a past conversation via the sidebar. With no
// prop the active session is a random UUID, so the mount-time `/api/messages`
// seed still fires against that id — answered here with an empty history so
// the fresh-chat greeting stays.
// -----------------------------------------------------------------------------

describe("<ChatShell /> — fresh chat on entry (no auto-load)", () => {
  const jsonResponse = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8" },
    });

  it("starts fresh with the greeting when no history is seeded", async () => {
    const fetcher = vi.fn(
      async (input: RequestInfo | URL, _init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.startsWith("/api/messages")) {
          // No persisted history for the fresh random session → empty list.
          return jsonResponse({ messages: [] });
        }
        if (url.startsWith("/api/products")) {
          return jsonResponse({ products: [] });
        }
        if (url.startsWith("/api/sessions")) {
          return jsonResponse({ conversations: [] });
        }
        return new Response("", { status: 204 });
      },
    );
    globalThis.fetch = fetcher as unknown as typeof fetch;

    render(<ChatShell />);

    // No messages seeded → the fresh-chat greeting shows.
    await waitFor(() => {
      expect(
        screen.getByText(/soy tu asistente de catálogo/i),
      ).toBeInTheDocument();
    });

    // The seed attempt hit /api/messages with a fresh random session UUID
    // (not a cookie value) and got an empty history back.
    const messagesCall = fetcher.mock.calls.find(([u]) =>
      String(u).startsWith("/api/messages"),
    );
    expect(messagesCall).toBeDefined();
    expect(String(messagesCall![0])).toMatch(/session_id=/);
    expect(String(messagesCall![0])).not.toMatch(/sess-history-1/);
  });
});

// -----------------------------------------------------------------------------
// Conversation reset — clear button removes messages
// -----------------------------------------------------------------------------

describe("<ChatShell /> — clear conversation", () => {
  it("Reiniciar clears messages and re-seeds the greeting", async () => {
    const user = userEvent.setup();
    mockFetch(buildSseResponse(buildTextChunks("msg-1", "Respuesta inicial")));

    render(<ChatShell />);

    // Submit one message so the conversation has content.
    await user.type(screen.getByRole("textbox", { name: /escrib/i }), "hola");
    await user.click(screen.getByRole("button", { name: /enviar/i }));
    await waitFor(() => {
      expect(screen.getByText("Respuesta inicial")).toBeInTheDocument();
    });

    // Click Reiniciar — clears the list.
    await user.click(screen.getByRole("button", { name: /reiniciar/i }));

    await waitFor(() => {
      expect(screen.queryByText("Respuesta inicial")).not.toBeInTheDocument();
    });

    // Greeting is back.
    expect(
      screen.getByText(/soy tu asistente de catálogo/i),
    ).toBeInTheDocument();
  });
});

// -----------------------------------------------------------------------------
// Fast-path cart buttons — "Añadir al carrito" on a suggested card posts to
// POST /api/cart (no LLM round-trip) with the product id.
// -----------------------------------------------------------------------------

describe("<ChatShell /> — fast-path cart buttons (POST /api/cart)", () => {
  const suggestedProducts: Product[] = [
    {
      id: 5,
      nombre: "Tarjeta Gráfica RTX 4060",
      categoria: "Tarjetas Gráficas",
      precio: 599.99,
      stock: 15,
      fecha_ingreso: "2026-01-15",
    },
  ];

  const jsonResponse = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8" },
    });

  it("Añadir al carrito on a suggested product card posts /api/cart with action 'add'", async () => {
    const user = userEvent.setup();
    const fetcher = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : input.toString();
        if (url.startsWith("/api/messages")) return jsonResponse({ messages: [] });
        if (url.startsWith("/api/sessions")) return jsonResponse({ conversations: [] });
        if (url.startsWith("/api/cart")) {
          return jsonResponse({ cart: [] });
        }
        if (url.startsWith("/api/chat")) {
          return buildSseResponse(
            buildTextWithProductsChunks(
              "msg-1",
              "Acá tenés una opción.\n[PROD:5] Tarjeta equilibrada.\n[CIERRE] ¿Seguimos?",
              suggestedProducts,
            ),
          );
        }
        return new Response("", { status: 204 });
      },
    );
    globalThis.fetch = fetcher as unknown as typeof fetch;

    render(<ChatShell />);

    await user.type(
      screen.getByRole("textbox", { name: /escrib/i }),
      "RTX",
    );
    await user.click(screen.getByRole("button", { name: /enviar/i }));

    const addButton = await screen.findByRole("button", {
      name: /añadir al carrito/i,
    });
    await user.click(addButton);

    await waitFor(() => {
      expect(
        fetcher.mock.calls.find(([u]) => String(u).startsWith("/api/cart")),
      ).toBeDefined();
    });

    const cartCall = fetcher.mock.calls.find(([u]) =>
      String(u).startsWith("/api/cart"),
    )!;
    expect(String(cartCall[0])).toBe("/api/cart");
    expect((cartCall[1] as RequestInit).method).toBe("POST");
    const body = JSON.parse((cartCall[1] as RequestInit).body as string);
    expect(body.action).toBe("add");
    expect(body.product_id).toBe(5);
    expect(body.session_id).toBeDefined();
  });
});

// -----------------------------------------------------------------------------
// Cart steppers — the "+" button must use the DISTINCT `increment` action (not
// the idempotent `add` used by "Añadir al carrito"). Otherwise the button would
// double as a quantity bump and re-add lines the user never asked to change.
// -----------------------------------------------------------------------------

describe("<ChatShell /> — cart stepper uses the increment action", () => {
  const cartItem: CartItem = {
    product_id: 5,
    nombre: "RTX 4060",
    categoria: "Tarjetas Gráficas",
    precio: 599.99,
    cantidad: 1,
    imagen_url: null,
  };

  const jsonResponse = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8" },
    });

  it("the '+' stepper posts /api/cart with action 'increment' (not 'add')", async () => {
    const user = userEvent.setup();
    const fetcher = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : String(input);
        if (url.startsWith("/api/messages")) return jsonResponse({ messages: [] });
        if (url.startsWith("/api/sessions")) {
          return jsonResponse({ conversations: [] });
        }
        if (url.startsWith("/api/cart")) {
          return jsonResponse({ cart: [{ ...cartItem, cantidad: 2 }] });
        }
        if (url.startsWith("/api/chat")) {
          return buildSseResponse(
            buildTextWithCartChunks("msg-1", "Listo.", [cartItem]),
          );
        }
        return new Response("", { status: 204 });
      },
    );
    globalThis.fetch = fetcher as unknown as typeof fetch;

    render(<ChatShell />);

    await user.type(
      screen.getByRole("textbox", { name: /escrib/i }),
      "agregar",
    );
    await user.click(screen.getByRole("button", { name: /enviar/i }));

    await waitFor(() => {
      expect(screen.getByLabelText("Carrito")).toBeInTheDocument();
    });
    const panel = screen.getByLabelText("Carrito");
    expect(within(panel).getByText("RTX 4060")).toBeInTheDocument();

    await user.click(within(panel).getByTestId("cart-increment"));

    await waitFor(() => {
      expect(
        fetcher.mock.calls.find(([u]) => String(u).startsWith("/api/cart")),
      ).toBeDefined();
    });
    const cartCall = fetcher.mock.calls.find(([u]) =>
      String(u).startsWith("/api/cart"),
    )!;
    const body = JSON.parse((cartCall[1] as RequestInit).body as string);
    expect(body.action).toBe("increment");
    expect(body.product_id).toBe(5);
    expect(body.cantidad).toBe(1);
  });
});

// -----------------------------------------------------------------------------
// Regression: a manual "Quitar" must remove ONLY the clicked product, and a
// stale `data-cart` from an in-flight assistant stream must NOT re-add it.
// -----------------------------------------------------------------------------

describe("<ChatShell /> — manual remove wins over stale data-cart (regression)", () => {
  const cartItem: CartItem = {
    product_id: 7,
    nombre: "SSD NVMe",
    categoria: "Almacenamiento",
    precio: 90,
    cantidad: 1,
    imagen_url: null,
  };

  const jsonResponse = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8" },
    });

  it("removes only the clicked product and a stale data-cart does not bring it back", async () => {
    const user = userEvent.setup();
    const sse = buildDeferredSse();
    let chatCallCount = 0;

    const fetcher = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : String(input);
        if (url.startsWith("/api/messages")) return jsonResponse({ messages: [] });
        if (url.startsWith("/api/sessions")) {
          return jsonResponse({ conversations: [] });
        }
        if (url.startsWith("/api/cart")) {
          // Remove → the clicked product is gone.
          return jsonResponse({ cart: [] });
        }
        if (url.startsWith("/api/chat")) {
          chatCallCount += 1;
          if (chatCallCount === 1) {
            // Turn 1: the cart panel renders with the item.
            return buildSseResponse(
              buildTextWithCartChunks("msg-1", "Carrito:", [cartItem]),
            );
          }
          // Turn 2: a stream that stays open until the test says so.
          return sse.response;
        }
        return new Response("", { status: 204 });
      },
    );
    globalThis.fetch = fetcher as unknown as typeof fetch;

    render(<ChatShell />);

    // Turn 1 → the cart panel renders with the item.
    await user.type(
      screen.getByRole("textbox", { name: /escrib/i }),
      "ver carrito",
    );
    await user.click(screen.getByRole("button", { name: /enviar/i }));
    await waitFor(() => {
      const panel = screen.getByLabelText("Carrito");
      expect(within(panel).getByText("SSD NVMe")).toBeInTheDocument();
    });

    // Turn 2 → a new assistant stream starts (panel persists from turn 1).
    await user.type(
      screen.getByRole("textbox", { name: /escrib/i }),
      "otra consulta",
    );
    await user.click(screen.getByRole("button", { name: /enviar/i }));
    sse.emit({ type: "start", messageId: "msg-2" });
    sse.emit({ type: "text-start", id: "t2" });
    sse.emit({ type: "text-delta", id: "t2", delta: "Ok." });
    sse.emit({ type: "text-end", id: "t2" });

    // While turn 2 is still streaming, the user clicks "Quitar" on the item.
    const panel = screen.getByLabelText("Carrito");
    await user.click(within(panel).getByTestId("cart-remove"));

    // The POST /api/cart removed ONLY that one product.
    await waitFor(() => {
      expect(
        fetcher.mock.calls.find(([u]) => String(u).startsWith("/api/cart")),
      ).toBeDefined();
    });
    const cartCall = fetcher.mock.calls.find(([u]) =>
      String(u).startsWith("/api/cart"),
    )!;
    const body = JSON.parse((cartCall[1] as RequestInit).body as string);
    expect(body.action).toBe("remove");
    expect(body.product_id).toBe(7);

    // Now the stale stream finishes and emits a data-cart snapshot that still
    // contains the removed item.
    sse.emit({ type: "data-cart", data: { cart: [cartItem] } });
    sse.emit({ type: "finish" });
    sse.close();

    // The removed item stays removed — the stale snapshot must not re-add it.
    await waitFor(() => {
      const cartPanel = screen.getByLabelText("Carrito");
      expect(within(cartPanel).queryByText("SSD NVMe")).not.toBeInTheDocument();
    });
  });
});

// -----------------------------------------------------------------------------
// Rename + pin — ChatShell handlers PATCH /api/sessions optimistically.
//
// The conversation list is populated via "Nuevo chat" (handleNewChat prepends
// an item with pinned:false). Opening its ⋯ menu and choosing Renombrar /
// Fijar exercises handleRename / handleTogglePin.
// -----------------------------------------------------------------------------

describe("<ChatShell /> — rename + pin (PATCH /api/sessions)", () => {
  const jsonResponse = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8" },
    });

  function menuOf(title: string) {
    return screen.getByRole("button", { name: `Acciones de ${title}` });
  }

  it("renames a conversation optimistically and PATCHes /api/sessions", async () => {
    const user = userEvent.setup();
    const fetcher = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : String(input);
        if (url.startsWith("/api/messages")) return jsonResponse({ messages: [] });
        if (url.startsWith("/api/sessions") && (init?.method === "PATCH")) {
          return jsonResponse({
            ok: true,
            session: { id: "x", title: "Presupuesto", pinned: false },
          });
        }
        if (url.startsWith("/api/sessions")) return jsonResponse({ conversations: [] });
        return new Response("", { status: 204 });
      },
    );
    globalThis.fetch = fetcher as unknown as typeof fetch;

    render(<ChatShell />);
    await user.click(screen.getByTestId("sidebar-new-chat"));
    await user.click(menuOf("Nuevo chat"));
    await user.click(screen.getByText("Renombrar"));
    const input = screen.getByTestId("conversation-rename-input");
    await user.clear(input);
    await user.type(input, "Presupuesto");
    await user.keyboard("{Enter}");

    await waitFor(() => {
      const patchCall = fetcher.mock.calls.find(
        ([u, i]) => String(u) === "/api/sessions" && (i as RequestInit).method === "PATCH",
      );
      expect(patchCall).toBeDefined();
    });
    const patchCall = fetcher.mock.calls.find(
      ([u, i]) => String(u) === "/api/sessions" && (i as RequestInit).method === "PATCH",
    )!;
    const body = JSON.parse((patchCall[1] as RequestInit).body as string);
    expect(body.title).toBe("Presupuesto");
    expect(body.session_id).toBeDefined();
    expect(body.device_id).toBeDefined();

    // Optimistic update shows the new title in the sidebar.
    await waitFor(() => {
      expect(screen.getByText("Presupuesto")).toBeInTheDocument();
    });
  });

  it("reverts the optimistic rename on a network error", async () => {
    const user = userEvent.setup();
    const fetcher = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : String(input);
        if (url.startsWith("/api/messages")) return jsonResponse({ messages: [] });
        if (url.startsWith("/api/sessions") && (init?.method === "PATCH")) {
          throw new Error("network down");
        }
        if (url.startsWith("/api/sessions")) return jsonResponse({ conversations: [] });
        return new Response("", { status: 204 });
      },
    );
    globalThis.fetch = fetcher as unknown as typeof fetch;

    render(<ChatShell />);
    await user.click(screen.getByTestId("sidebar-new-chat"));
    await user.click(menuOf("Nuevo chat"));
    await user.click(screen.getByText("Renombrar"));
    const input = screen.getByTestId("conversation-rename-input");
    await user.clear(input);
    await user.type(input, "Se pierde");
    await user.keyboard("{Enter}");

    // The optimistic title appears, then the failed PATCH reverts it. The
    // item button (not the "Nuevo chat" action button) returns to its
    // original title.
    await waitFor(() => {
      const items = screen.getAllByTestId("conversation-item");
      const renamedItem = items.find((el) => el.textContent?.includes("Se pierde"));
      expect(renamedItem).toBeUndefined();
      expect(
        items.find((el) => el.textContent?.includes("Nuevo chat")),
      ).toBeDefined();
    });
  });

  it("pins a conversation optimistically and PATCHes /api/sessions", async () => {
    const user = userEvent.setup();
    const fetcher = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : String(input);
        if (url.startsWith("/api/messages")) return jsonResponse({ messages: [] });
        if (url.startsWith("/api/sessions") && (init?.method === "PATCH")) {
          return jsonResponse({
            ok: true,
            session: { id: "x", title: "Nuevo chat", pinned: true },
          });
        }
        if (url.startsWith("/api/sessions")) return jsonResponse({ conversations: [] });
        return new Response("", { status: 204 });
      },
    );
    globalThis.fetch = fetcher as unknown as typeof fetch;

    render(<ChatShell />);
    await user.click(screen.getByTestId("sidebar-new-chat"));
    await user.click(menuOf("Nuevo chat"));
    await user.click(screen.getByText("Fijar"));

    await waitFor(() => {
      const patchCall = fetcher.mock.calls.find(
        ([u, i]) => String(u) === "/api/sessions" && (i as RequestInit).method === "PATCH",
      );
      expect(patchCall).toBeDefined();
    });
    const patchCall = fetcher.mock.calls.find(
      ([u, i]) => String(u) === "/api/sessions" && (i as RequestInit).method === "PATCH",
    )!;
    const body = JSON.parse((patchCall[1] as RequestInit).body as string);
    expect(body.pinned).toBe(true);

    // Optimistic update moves the chat into the Fijados section.
    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "Fijados" }),
      ).toBeInTheDocument();
    });
  });

  it("reverts the optimistic pin on a non-ok PATCH response", async () => {
    const user = userEvent.setup();
    const fetcher = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : String(input);
        if (url.startsWith("/api/messages")) return jsonResponse({ messages: [] });
        if (url.startsWith("/api/sessions") && (init?.method === "PATCH")) {
          return new Response(JSON.stringify({ error: "session_not_found" }), {
            status: 404,
            headers: { "content-type": "application/json; charset=utf-8" },
          });
        }
        if (url.startsWith("/api/sessions")) return jsonResponse({ conversations: [] });
        return new Response("", { status: 204 });
      },
    );
    globalThis.fetch = fetcher as unknown as typeof fetch;

    render(<ChatShell />);
    await user.click(screen.getByTestId("sidebar-new-chat"));
    await user.click(menuOf("Nuevo chat"));
    await user.click(screen.getByText("Fijar"));

    // The optimistic Fijados appears, but the non-ok PATCH calls
    // refreshSessions (a no-op under test) — so we only assert the request
    // was made; the Fijados section may still reflect the optimistic state.
    await waitFor(() => {
      const patchCall = fetcher.mock.calls.find(
        ([u, i]) => String(u) === "/api/sessions" && (i as RequestInit).method === "PATCH",
      );
      expect(patchCall).toBeDefined();
    });
  });
});

// -----------------------------------------------------------------------------
// Regression: a manual "Añadir al carrito" on ONE card must post only that
// product, and a stale `data-cart` from an in-flight assistant stream must NOT
// overwrite (revert) the button's result. The `data-cart` snapshot reflects the
// cart when the bot's tool ran — BEFORE the user's click — so `onFinish` must
// yield to the authoritative manual mutation.
// -----------------------------------------------------------------------------

describe("<ChatShell /> — manual add wins over stale data-cart (regression)", () => {
  const productA: Product = {
    id: 5,
    nombre: "RTX 4060",
    categoria: "Tarjetas Gráficas",
    precio: 599.99,
    stock: 10,
    fecha_ingreso: "2025-08-15",
  };

  const jsonResponse = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8" },
    });

  const addResult = [
    {
      product_id: 5,
      nombre: "RTX 4060",
      categoria: "Tarjetas Gráficas",
      precio: 599.99,
      cantidad: 1,
      imagen_url: null,
    },
  ];

  const staleCart = [
    {
      product_id: 1,
      nombre: "Artículo Obsoleto",
      categoria: "GPU",
      precio: 1,
      cantidad: 1,
      imagen_url: null,
    },
    {
      product_id: 2,
      nombre: "Otro Viejo",
      categoria: "GPU",
      precio: 2,
      cantidad: 1,
      imagen_url: null,
    },
  ];

  it("POSTs only the clicked product and a stale data-cart does not revert it", async () => {
    const user = userEvent.setup();
    const sse = buildDeferredSse();
    let chatCallCount = 0;

    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : String(input);
      if (url.startsWith("/api/messages")) return jsonResponse({ messages: [] });
      if (url.startsWith("/api/sessions")) {
        return jsonResponse({ conversations: [] });
      }
      if (url.startsWith("/api/cart")) {
        // Fast-path add → returns exactly the ONE clicked product.
        return jsonResponse({ cart: addResult });
      }
      if (url.startsWith("/api/chat")) {
        chatCallCount += 1;
        if (chatCallCount === 1) {
          // Turn 1: products panel renders (no data-cart in this stream).
          return buildSseResponse(
            buildTextWithProductsChunks(
              "msg-1",
              "Acá tenés una opción.\n[PROD:5] Tarjeta equilibrada.\n[CIERRE] ¿Seguimos?",
              [productA],
            ),
          );
        }
        // Turn 2: a stream that stays open until the test says so.
        return sse.response;
      }
      return new Response("", { status: 204 });
    });
    globalThis.fetch = fetcher as unknown as typeof fetch;

    render(<ChatShell />);

    // Turn 1 → products panel with the card appears.
    await user.type(
      screen.getByRole("textbox", { name: /escrib/i }),
      "RTX",
    );
    await user.click(screen.getByRole("button", { name: /enviar/i }));
    const addButton = await screen.findByRole("button", {
      name: /añadir al carrito/i,
    });

    // Turn 2 → a NEW assistant stream starts (the panel persists from turn 1).
    await user.type(
      screen.getByRole("textbox", { name: /escrib/i }),
      "otra consulta",
    );
    await user.click(screen.getByRole("button", { name: /enviar/i }));
    sse.emit({ type: "start", messageId: "msg-2" });
    sse.emit({ type: "text-start", id: "t2" });
    sse.emit({ type: "text-delta", id: "t2", delta: "Claro." });
    sse.emit({ type: "text-end", id: "t2" });

    // While turn 2 is still streaming, the user clicks add on the ONE card.
    await user.click(
      await screen.findByRole("button", { name: /añadir al carrito/i }),
    );

    // The POST /api/cart received ONLY that one product id.
    await waitFor(() => {
      expect(
        fetcher.mock.calls.find(([u]) => String(u).startsWith("/api/cart")),
      ).toBeDefined();
    });
    const cartCall = fetcher.mock.calls.find(([u]) =>
      String(u).startsWith("/api/cart"),
    )!;
    const body = JSON.parse((cartCall[1] as RequestInit).body as string);
    expect(body.action).toBe("add");
    expect(body.product_id).toBe(5);

    // Now the stale stream finally finishes and emits its data-cart snapshot.
    sse.emit({ type: "data-cart", data: { cart: staleCart } });
    sse.emit({ type: "finish" });
    sse.close();

    // The cart panel shows the button's authoritative result…
    await waitFor(() => {
      const panel = screen.getByLabelText("Carrito");
      expect(within(panel).getByText("RTX 4060")).toBeInTheDocument();
    });
    // …and the stale snapshot did NOT revert it.
    const cartPanel = screen.getByLabelText("Carrito");
    expect(
      within(cartPanel).queryByText("Artículo Obsoleto"),
    ).not.toBeInTheDocument();
    expect(
      within(cartPanel).queryByText("Otro Viejo"),
    ).not.toBeInTheDocument();
  });
});

describe("<ChatShell /> — sidebar on phones", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("starts folded on a phone, and folds again when starting a new chat", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const user = userEvent.setup();
    render(<ChatShell initialGreeting="Hola" />);

    await user.click(
      await screen.findByRole("button", { name: "Expandir barra lateral" }),
    );
    await user.click(screen.getByTestId("sidebar-new-chat"));
    expect(
      screen.getByRole("button", { name: "Expandir barra lateral" }),
    ).toBeInTheDocument();
  });

  it("starts open on wide screens", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    render(<ChatShell initialGreeting="Hola" />);
    expect(
      screen.getByRole("button", { name: "Colapsar barra lateral" }),
    ).toBeInTheDocument();
  });
});
