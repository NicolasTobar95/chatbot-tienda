/**
 * Sidebar component test — conversation rail capability.
 *
 * Asserts:
 *   - renders the "Nuevo chat" button,
 *   - renders one item per conversation with its title,
 *   - calls `onSelect(id)` when a conversation is clicked,
 *   - calls `onNewChat`,
 *   - collapses to the icon rail.
 */

import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { Sidebar, type SidebarConversation } from "@/components/Sidebar";

const sampleConversations: SidebarConversation[] = [
  { id: "sess-aaa", title: "Compra de mesa", updatedAt: "2026-08-20T10:00:00.000Z" },
  { id: "sess-bbb", title: "Devolución", updatedAt: "2026-08-18T09:00:00.000Z" },
];

const defaultProps = {
  onSelect: () => {},
  onNewChat: () => {},
  activeId: null,
  collapsed: false,
  onToggleCollapse: () => {},
  onRename: () => {},
  onTogglePin: () => {},
};

describe("<Sidebar />", () => {
  it("renders the Nuevo chat button", () => {
    render(
      <Sidebar
        conversations={[]}
        activeId={null}
        onSelect={() => {}}
        onNewChat={() => {}}
        collapsed={false}
        onToggleCollapse={() => {}}
        onRename={() => {}}
        onTogglePin={() => {}}
      />,
    );
    expect(screen.getByTestId("sidebar-new-chat")).toHaveTextContent(/nuevo chat/i);
  });

  it("renders one item per conversation with its title", () => {
    render(
      <Sidebar
        conversations={sampleConversations}
        activeId={null}
        onSelect={() => {}}
        onNewChat={() => {}}
        collapsed={false}
        onToggleCollapse={() => {}}
        onRename={() => {}}
        onTogglePin={() => {}}
      />,
    );
    expect(screen.getByText("Compra de mesa")).toBeInTheDocument();
    expect(screen.getByText("Devolución")).toBeInTheDocument();
    expect(screen.getAllByTestId("conversation-item")).toHaveLength(2);
  });

  it("calls onSelect with the conversation id when clicked", () => {
    const onSelect = vi.fn();
    render(
      <Sidebar
        conversations={sampleConversations}
        activeId={null}
        onSelect={onSelect}
        onNewChat={() => {}}
        collapsed={false}
        onToggleCollapse={() => {}}
        onRename={() => {}}
        onTogglePin={() => {}}
      />,
    );
    fireEvent.click(screen.getByText("Devolución"));
    expect(onSelect).toHaveBeenCalledWith("sess-bbb");
  });

  it("calls onNewChat", () => {
    const onNewChat = vi.fn();
    render(
      <Sidebar
        conversations={[]}
        activeId={null}
        onSelect={() => {}}
        onNewChat={onNewChat}
        collapsed={false}
        onToggleCollapse={() => {}}
        onRename={() => {}}
        onTogglePin={() => {}}
      />,
    );
    fireEvent.click(screen.getByTestId("sidebar-new-chat"));
    expect(onNewChat).toHaveBeenCalledTimes(1);
  });

  it("marks the active conversation with aria-current", () => {
    render(
      <Sidebar
        conversations={sampleConversations}
        activeId="sess-aaa"
        onSelect={() => {}}
        onNewChat={() => {}}
        collapsed={false}
        onToggleCollapse={() => {}}
        onRename={() => {}}
        onTogglePin={() => {}}
      />,
    );
    const active = screen.getByText("Compra de mesa").closest("button");
    expect(active).toHaveAttribute("aria-current", "true");
  });

  it("collapses to the icon rail (hides conversation titles)", () => {
    const onToggle = vi.fn();
    render(
      <Sidebar
        conversations={sampleConversations}
        activeId={null}
        onSelect={() => {}}
        onNewChat={() => {}}
        collapsed={true}
        onToggleCollapse={onToggle}
        onRename={() => {}}
        onTogglePin={() => {}}
      />,
    );
    expect(screen.queryByText("Compra de mesa")).not.toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/expandir barra lateral/i));
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});

// -----------------------------------------------------------------------------
// Day-grouped conversation history — conversations are bucketed under a day
// header ("Hoy" / "Hace 1 día" / "Hace N días" / localized date) instead of
// showing a per-item date.
// -----------------------------------------------------------------------------

describe("<Sidebar /> — grouped by day", () => {
  const isoDaysAgo = (days: number) =>
    new Date(Date.now() - days * 86_400_000).toISOString();

  const conversations: SidebarConversation[] = [
    { id: "t1", title: "Chat de hoy", updatedAt: isoDaysAgo(0) },
    { id: "t2", title: "Chat de ayer", updatedAt: isoDaysAgo(1) },
    { id: "t3", title: "Chat hace dias", updatedAt: isoDaysAgo(3) },
    { id: "t4", title: "Chat antiguo", updatedAt: isoDaysAgo(10) },
  ];

  it("groups conversations under the right day headers", () => {
    render(<Sidebar conversations={conversations} {...defaultProps} />);

    expect(screen.getByRole("heading", { name: "Hoy" })).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Hace 1 día" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Hace 3 días" }),
    ).toBeInTheDocument();

    const oldLabel = new Date(isoDaysAgo(10)).toLocaleDateString("es", {
      day: "numeric",
      month: "long",
    });
    expect(
      screen.getByRole("heading", { name: oldLabel }),
    ).toBeInTheDocument();

    // All conversations are present under their group.
    expect(screen.getByText("Chat de hoy")).toBeInTheDocument();
    expect(screen.getByText("Chat de ayer")).toBeInTheDocument();
    expect(screen.getByText("Chat hace dias")).toBeInTheDocument();
    expect(screen.getByText("Chat antiguo")).toBeInTheDocument();
    expect(screen.getAllByTestId("conversation-item")).toHaveLength(4);
  });

  it("does not render a per-item date next to a conversation", () => {
    const { container } = render(
      <Sidebar conversations={conversations} {...defaultProps} />,
    );

    // Each conversation item button carries ONLY its title; the ⋯ menu is the
    // sole sibling (a per-item date is never rendered).
    const items = container.querySelectorAll(
      '[data-testid="conversation-item"]',
    );
    expect(items).toHaveLength(4);
    items.forEach((item) => {
      expect(item.textContent).not.toMatch(/\d{1,2}\s+(?:de\s+)?\w+|\d{1,2}:\d{2}/);
      const siblings = item.parentElement ? Array.from(item.parentElement.children) : [];
      // No `<time>` date element lives alongside the title button.
      expect(siblings.some((s) => s.tagName === "TIME")).toBe(false);
    });
  });

  it("collapsed mode hides the day headers (icon rail)", () => {
    const { container } = render(
      <Sidebar
        conversations={conversations}
        {...defaultProps}
        collapsed={true}
      />,
    );
    expect(
      container.querySelectorAll("h3").length,
    ).toBe(0);
    expect(screen.getAllByTestId("conversation-item")).toHaveLength(4);
  });
});

// -----------------------------------------------------------------------------
// Pinned conversations — a "Fijados" section at the top; pinned chats are NOT
// repeated in the day groups below.
// -----------------------------------------------------------------------------

describe("<Sidebar /> — Fijados (pinned section)", () => {
  const pinnedConv: SidebarConversation[] = [
    { id: "pin-1", title: "Chat fijado", updatedAt: "2026-08-10T10:00:00.000Z", pinned: true },
    { id: "pin-2", title: "Otro fijado", updatedAt: "2026-08-05T10:00:00.000Z", pinned: true },
  ];
  const mixed: SidebarConversation[] = [
    ...pinnedConv,
    { id: "norm-1", title: "Chat normal", updatedAt: "2026-08-12T10:00:00.000Z" },
  ];

  it("renders a Fijados section when there are pinned chats", () => {
    render(<Sidebar conversations={mixed} {...defaultProps} />);
    expect(screen.getByRole("heading", { name: "Fijados" })).toBeInTheDocument();
  });

  it("does NOT render a Fijados section when nothing is pinned", () => {
    render(<Sidebar conversations={sampleConversations} {...defaultProps} />);
    expect(screen.queryByRole("heading", { name: "Fijados" })).not.toBeInTheDocument();
  });

  it("shows pinned chats inside Fijados and not in the day groups", () => {
    render(<Sidebar conversations={mixed} {...defaultProps} />);
    // The pinned section holds both pinned conversations.
    const pinnedSection = screen.getByTestId("conversations-pinned");
    expect(pinnedSection).toHaveTextContent("Chat fijado");
    expect(pinnedSection).toHaveTextContent("Otro fijado");
    // Neither pinned chat leaks into the day-grouped list.
    const daySections = screen.getByRole("navigation", {
      name: "Lista de conversaciones",
    });
    expect(daySections).toHaveTextContent("Chat normal");
    // The pinned section and the day list together hold all three items.
    expect(screen.getAllByTestId("conversation-item")).toHaveLength(3);
  });

  it("marks pinned items with data-pinned=true", () => {
    render(<Sidebar conversations={mixed} {...defaultProps} />);
    const pinnedItem = screen.getByText("Chat fijado").closest(
      '[data-testid="conversation-item"]',
    );
    expect(pinnedItem).toHaveAttribute("data-pinned", "true");
    const normalItem = screen.getByText("Chat normal").closest(
      '[data-testid="conversation-item"]',
    );
    expect(normalItem).toHaveAttribute("data-pinned", "false");
  });
});

// -----------------------------------------------------------------------------
// Per-item ⋯ menu — open/close, rename, pin, and no onSelect propagation.
// -----------------------------------------------------------------------------

describe("<Sidebar /> — ⋯ menu", () => {
  const convs: SidebarConversation[] = [
    { id: "sess-1", title: "Compra", updatedAt: "2026-08-20T10:00:00.000Z" },
  ];

  it("opens the menu and shows Renombrar / Fijar", () => {
    render(<Sidebar conversations={convs} {...defaultProps} />);
    fireEvent.click(screen.getByTestId("conversation-menu"));
    expect(screen.getByTestId("conversation-menu-popover")).toBeInTheDocument();
    expect(screen.getByText("Renombrar")).toBeInTheDocument();
    expect(screen.getByText("Fijar")).toBeInTheDocument();
  });

  it("shows Desfijar for a pinned conversation", () => {
    render(
      <Sidebar
        conversations={[{ ...convs[0]!, pinned: true }]}
        {...defaultProps}
      />,
    );
    fireEvent.click(screen.getByTestId("conversation-menu"));
    expect(screen.getByText("Desfijar")).toBeInTheDocument();
  });

  it("closes the menu on Escape", () => {
    render(<Sidebar conversations={convs} {...defaultProps} />);
    fireEvent.click(screen.getByTestId("conversation-menu"));
    expect(screen.getByTestId("conversation-menu-popover")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(
      screen.queryByTestId("conversation-menu-popover"),
    ).not.toBeInTheDocument();
  });

  it("Fijar calls onTogglePin(id, true) and does NOT fire onSelect", () => {
    const onTogglePin = vi.fn();
    const onSelect = vi.fn();
    render(
      <Sidebar
        conversations={convs}
        {...defaultProps}
        onTogglePin={onTogglePin}
        onSelect={onSelect}
      />,
    );
    fireEvent.click(screen.getByTestId("conversation-menu"));
    fireEvent.click(screen.getByText("Fijar"));
    expect(onTogglePin).toHaveBeenCalledWith("sess-1", true);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("Desfijar calls onTogglePin(id, false)", () => {
    const onTogglePin = vi.fn();
    render(
      <Sidebar
        conversations={[{ ...convs[0]!, pinned: true }]}
        {...defaultProps}
        onTogglePin={onTogglePin}
      />,
    );
    fireEvent.click(screen.getByTestId("conversation-menu"));
    fireEvent.click(screen.getByText("Desfijar"));
    expect(onTogglePin).toHaveBeenCalledWith("sess-1", false);
  });
});

// -----------------------------------------------------------------------------
// Inline rename — Enter saves, Escape cancels, empty is ignored, no onSelect.
// -----------------------------------------------------------------------------

describe("<Sidebar /> — inline rename", () => {
  const convs: SidebarConversation[] = [
    { id: "sess-1", title: "Compra", updatedAt: "2026-08-20T10:00:00.000Z" },
  ];

  it("saves the new trimmed title on Enter and calls onRename", () => {
    const onRename = vi.fn();
    render(
      <Sidebar conversations={convs} {...defaultProps} onRename={onRename} />,
    );
    fireEvent.click(screen.getByTestId("conversation-menu"));
    fireEvent.click(screen.getByText("Renombrar"));
    const input = screen.getByTestId("conversation-rename-input");
    fireEvent.change(input, { target: { value: "  Nueva compra  " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onRename).toHaveBeenCalledWith("sess-1", "Nueva compra");
  });

  it("cancels on Escape without calling onRename", () => {
    const onRename = vi.fn();
    render(
      <Sidebar conversations={convs} {...defaultProps} onRename={onRename} />,
    );
    fireEvent.click(screen.getByTestId("conversation-menu"));
    fireEvent.click(screen.getByText("Renombrar"));
    const input = screen.getByTestId("conversation-rename-input");
    fireEvent.change(input, { target: { value: "otro" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(onRename).not.toHaveBeenCalled();
    expect(
      screen.queryByTestId("conversation-rename-input"),
    ).not.toBeInTheDocument();
  });

  it("ignores a blank/whitespace rename (no onRename call)", () => {
    const onRename = vi.fn();
    render(
      <Sidebar conversations={convs} {...defaultProps} onRename={onRename} />,
    );
    fireEvent.click(screen.getByTestId("conversation-menu"));
    fireEvent.click(screen.getByText("Renombrar"));
    const input = screen.getByTestId("conversation-rename-input");
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onRename).not.toHaveBeenCalled();
  });

  it("does NOT fire onSelect when renaming", () => {
    const onSelect = vi.fn();
    render(
      <Sidebar conversations={convs} {...defaultProps} onSelect={onSelect} />,
    );
    fireEvent.click(screen.getByTestId("conversation-menu"));
    fireEvent.click(screen.getByText("Renombrar"));
    const input = screen.getByTestId("conversation-rename-input");
    fireEvent.change(input, { target: { value: "Nuevo" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSelect).not.toHaveBeenCalled();
  });
});
