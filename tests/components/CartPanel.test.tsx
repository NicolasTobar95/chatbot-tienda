/**
 * CartPanel component test — Phase 8 cart enhancements.
 *
 * Covers:
 *   - the header shows a decorative cart icon next to the "Carrito" label.
 *   - each item renders as a compact card: thumbnail (image when
 *     `imagen_url` is present, placeholder otherwise), name, category, price.
 *   - "Quitar" fires `removeFromCart` with the product id.
 *   - "Vaciar" fires `clearCart`.
 *   - "Vacío" when the cart is empty.
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CartPanel } from "@/components/CartPanel";
import type { CartItem } from "@/lib/schemas";

afterEach(() => {
  cleanup();
});

const items: CartItem[] = [
  {
    product_id: 18,
    nombre: "RTX 4060",
    categoria: "Tarjetas Gráficas",
    precio: 599.99,
    cantidad: 2,
    imagen_url: "https://example.com/rtx4060.jpg",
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

describe("<CartPanel /> — header", () => {
  it("renders a decorative cart icon next to the 'Carrito' label", () => {
    const { container } = render(<CartPanel cart={[]} />);

    const header = container.querySelector("header");
    expect(header).not.toBeNull();
    const icon = header!.querySelector("svg[aria-hidden='true']");
    expect(icon).not.toBeNull();
    expect(within(header!).getByText("Carrito")).toBeInTheDocument();
  });
});

describe("<CartPanel /> — item cards with image", () => {
  it("renders the product image thumbnail when imagen_url is present", () => {
    const { container } = render(<CartPanel cart={[items[0]!]} />);

    const img = container.querySelector("img");
    expect(img).not.toBeNull();
    expect(img).toHaveAttribute("src", items[0]!.imagen_url!);
    expect(img).toHaveAccessibleName(items[0]!.nombre);
  });

  it("renders a placeholder thumbnail when imagen_url is absent", () => {
    render(<CartPanel cart={[items[1]!]} />);

    expect(
      screen.getByRole("img", { name: "Imagen no disponible" }),
    ).toBeInTheDocument();
  });

  it("renders name, category and formatted price per item", () => {
    render(<CartPanel cart={items} />);

    const aside = screen.getByLabelText("Carrito");
    expect(within(aside).getByText("RTX 4060")).toBeInTheDocument();
    expect(within(aside).getByText("Tarjetas Gráficas")).toBeInTheDocument();
    // Pesos chilenos: sin decimales (599.99 → $600).
    expect(within(aside).getByText("$600 cada una")).toBeInTheDocument();
    expect(within(aside).getByText("Ryzen 7 7700X")).toBeInTheDocument();
  });
});

describe("<CartPanel /> — quantity stepper", () => {
  it("renders the current cantidad and a −/+ stepper per item", () => {
    render(<CartPanel cart={items} onIncrement={() => {}} onDecrement={() => {}} />);

    expect(screen.getByText("2")).toBeInTheDocument();
    expect(screen.getByText("1")).toBeInTheDocument();
    expect(screen.getAllByTestId("cart-decrement")).toHaveLength(items.length);
    expect(screen.getAllByTestId("cart-increment")).toHaveLength(items.length);
  });

  it("'+' fires onIncrement with the product id", async () => {
    const user = userEvent.setup();
    const onIncrement = vi.fn();
    render(<CartPanel cart={items} onIncrement={onIncrement} />);

    const incrementButtons = screen.getAllByTestId("cart-increment");
    await user.click(incrementButtons[0]!);

    expect(onIncrement).toHaveBeenCalledWith(18);
  });

  it("'−' fires onDecrement with the product id and its current cantidad", async () => {
    const user = userEvent.setup();
    const onDecrement = vi.fn();
    render(<CartPanel cart={items} onDecrement={onDecrement} />);

    const decrementButtons = screen.getAllByTestId("cart-decrement");
    await user.click(decrementButtons[1]!);

    expect(onDecrement).toHaveBeenCalledWith(19, 1);
  });

  it("does not render the stepper when both callbacks are absent (read-only)", () => {
    render(<CartPanel cart={items} />);

    expect(screen.queryAllByTestId("cart-increment")).toHaveLength(0);
    expect(screen.queryAllByTestId("cart-decrement")).toHaveLength(0);
  });
});

describe("<CartPanel /> — total", () => {
  it("shows a Total row reflecting precio * cantidad", () => {
    render(<CartPanel cart={items} />);

    const aside = screen.getByLabelText("Carrito");
    expect(within(aside).getByText("Total")).toBeInTheDocument();
    // 599.99 * 2 + 449.5 * 1 = 1649.48
    expect(within(aside).getByText("$1.649")).toBeInTheDocument();
  });

  it("does not render a Total row when the cart is empty", () => {
    render(<CartPanel cart={[]} />);

    expect(screen.queryByText("Total")).not.toBeInTheDocument();
  });

  it("renders a numeric Total (not NaN) when an item has an undefined cantidad", () => {
    // A legacy cart row persisted before `cantidad` existed has no quantity.
    // The panel must fall back to 1 so the Total is never NaN.
    const legacy = [{ ...items[0]!, cantidad: undefined as unknown as number }];
    render(<CartPanel cart={legacy} />);

    const aside = screen.getByLabelText("Carrito");
    const totalLabel = within(aside).getByText("Total");
    const footer = totalLabel.closest("footer");
    // 599.99 * 1 → $600 — a numeric total, never NaN.
    expect(footer!.textContent).toMatch(/\$600$/);
    expect(footer!.textContent).not.toContain("NaN");
  });
});

describe("<CartPanel /> — actions", () => {
  it("'Quitar' fires removeFromCart with the product id", async () => {
    const user = userEvent.setup();
    const removeFromCart = vi.fn();
    render(<CartPanel cart={items} removeFromCart={removeFromCart} />);

    const removeButtons = screen.getAllByTestId("cart-remove");
    expect(removeButtons).toHaveLength(items.length);
    await user.click(removeButtons[0]!);

    expect(removeFromCart).toHaveBeenCalledWith(18);
  });

  it("'Vaciar' fires clearCart", async () => {
    const user = userEvent.setup();
    const clearCart = vi.fn();
    render(<CartPanel cart={items} clearCart={clearCart} />);

    await user.click(screen.getByRole("button", { name: /vaciar/i }));
    expect(clearCart).toHaveBeenCalledTimes(1);
  });

  it("does not render action buttons when callbacks are absent (read-only)", () => {
    render(<CartPanel cart={items} />);

    expect(screen.queryAllByTestId("cart-remove")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: /vaciar/i })).not.toBeInTheDocument();
  });
});

describe("<CartPanel /> — empty state", () => {
  it("shows 'Vacío' when the cart is empty", () => {
    render(<CartPanel cart={[]} />);

    expect(screen.getByText("Vacío")).toBeInTheDocument();
  });
});