/**
 * Sidebar — collapsible left conversation rail for the chat shell.
 *
 * Purely presentational: it receives the conversation list, the active id,
 * and a set of callbacks (select / new chat / toggle collapse /
 * rename / toggle pin). It owns NO data-fetching — the parent (`ChatShell`)
 * loads the list from `GET /api/sessions` and forwards it here. This keeps
 * the component trivial to unit-test (render + assert + fire callbacks).
 *
 * Layout (Tailwind v4, CSS tokens only):
 *   - Logo/title row at the top with a collapse toggle.
 *   - Prominent "Nuevo chat" button (purple secondary accent).
 *   - A "Fijados" section at the top holding every pinned conversation
 *     (pinned chats are NOT repeated in the day groups below).
 *   - Scrollable list of the remaining conversations grouped by day (title
 *     under a "Hoy" / "Hace N días" / date header), each an independent
 *     focusable item; the active item is highlighted with the purple accent.
 *
 * Per-item actions: a "⋯" menu (data-testid="conversation-menu") with
 * "Renombrar" and "Fijar"/"Desfijar". "Renombrar" swaps the title for an
 * inline `<input>` (data-testid="conversation-rename-input"); Enter saves
 * (calls `onRename`), Escape cancels. The menu closes on outside click or
 * Escape. Menu and rename interactions stop propagation so they never fire
 * `onSelect`.
 *
 * Collapsed state narrows the rail to an icon rail (toggle + "+" + "⚙"),
 * keeping it functional on small screens.
 *
 * Accessibility:
 *   - `aside` with `aria-label="Conversaciones"`.
 *   - Conversation list is a `nav` with a `ul`/`li` of buttons; each carries
 *     `data-testid="conversation-item"` and `aria-current` when active.
 *   - The ⋯ menu and its actions are real `<button>`s with `aria-label`s.
 *   - The toggle exposes an `aria-label`.
 */

import { useEffect, useRef, useState } from "react";

export interface SidebarConversation {
  id: string;
  title: string;
  updatedAt: string;
  /** Whether the conversation is pinned to the "Fijados" section. */
  pinned?: boolean;
}

export interface SidebarProps {
  conversations: SidebarConversation[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onNewChat: () => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  onRename: (id: string, title: string) => void;
  onTogglePin: (id: string, pinned: boolean) => void;
}

/**
 * Day label for grouping the conversation list. `now` is injectable for
 * deterministic tests.
 *   - today        → "Hoy"
 *   - 1 day ago    → "Hace 1 día"
 *   - 2..7 days    → "Hace N días"
 *   - older        → localized `es` date (e.g. "20 de agosto")
 */
function getDayLabel(updatedAt: string, now: Date = new Date()): string {
  const d = new Date(updatedAt);
  if (Number.isNaN(d.getTime())) return "";
  const startOf = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const dayDiff = Math.round((startOf(now) - startOf(d)) / 86_400_000);
  if (dayDiff <= 0) return "Hoy";
  if (dayDiff === 1) return "Hace 1 día";
  if (dayDiff <= 7) return `Hace ${dayDiff} días`;
  return d.toLocaleDateString("es", { day: "numeric", month: "long" });
}

interface DayGroup {
  label: string;
  conversations: SidebarConversation[];
}

/** Group a DESC-sorted list into day buckets, preserving order. */
function groupByDay(
  conversations: SidebarConversation[],
  now: Date = new Date(),
): DayGroup[] {
  const groups: DayGroup[] = [];
  for (const conv of conversations) {
    const label = getDayLabel(conv.updatedAt, now);
    const last = groups[groups.length - 1];
    if (last && last.label === label) {
      last.conversations.push(conv);
    } else {
      groups.push({ label, conversations: [conv] });
    }
  }
  return groups;
}

// ----------------------------------------------------------------------------
// ConversationItem — one row: title (or inline rename input) + ⋯ menu.
// Receives the menu/edit state from `Sidebar`; keeps only the rename draft
// (seeded from the current title whenever editing starts).
// ----------------------------------------------------------------------------

function ConversationItem({
  conv,
  active,
  collapsed,
  onSelect,
  onTogglePin,
  menuOpenId,
  onToggleMenu,
  editingId,
  onStartRename,
  onCancelRename,
  onSaveRename,
}: {
  conv: SidebarConversation;
  active: boolean;
  collapsed?: boolean;
  onSelect: (id: string) => void;
  onTogglePin: (id: string, pinned: boolean) => void;
  menuOpenId: string | null;
  onToggleMenu: (id: string) => void;
  editingId: string | null;
  onStartRename: (id: string) => void;
  onCancelRename: () => void;
  onSaveRename: (id: string, title: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const isEditing = editingId === conv.id;
  const [draft, setDraft] = useState(conv.title);
  const menuOpen = menuOpenId === conv.id;
  const pinned = conv.pinned === true;

  // Seed the draft with the current title whenever this row enters edit mode
  // (covers a title that changed since the row first mounted).
  useEffect(() => {
    if (isEditing) {
      setDraft(conv.title);
      inputRef.current?.select();
    }
  }, [isEditing, conv.title]);

  if (collapsed) {
    // Compact icon-rail variant: no menu, just a dot that selects.
    return (
      <li key={conv.id}>
        <button
          type="button"
          data-testid="conversation-item"
          data-active={active ? "true" : "false"}
          data-pinned={pinned ? "true" : "false"}
          onClick={() => onSelect(conv.id)}
          aria-current={active ? "true" : undefined}
          title={conv.title}
          aria-label={conv.title}
          className={`w-full truncate rounded-(--radius-md) px-3 py-2 text-center text-sm transition ${
            active
              ? "bg-(--color-accent-2)/15 text-(--color-ink) ring-1 ring-inset ring-(--color-accent-2)/40"
              : "text-(--color-ink-muted) hover:bg-(--color-surface-raised) hover:text-(--color-ink)"
          }`}
        >
          •
        </button>
      </li>
    );
  }

  return (
    <li className="group relative">
      {isEditing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSaveRename(conv.id, draft);
          }}
          className="flex items-center gap-1 rounded-(--radius-md) bg-(--color-surface-raised) px-2 py-1 ring-1 ring-inset ring-(--color-accent-2)/40"
        >
          <input
            ref={inputRef}
            data-testid="conversation-rename-input"
            type="text"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                onCancelRename();
              } else if (e.key === "Enter") {
                e.preventDefault();
                onSaveRename(conv.id, draft);
              }
            }}
            aria-label={`Renombrar ${conv.title}`}
            className="min-w-0 flex-1 bg-transparent text-sm text-(--color-ink) focus:outline-none"
          />
          <button
            type="submit"
            aria-label="Guardar nombre"
            className="text-xs text-(--color-accent-2) hover:text-(--color-accent-2-strong)"
          >
            ✓
          </button>
          <button
            type="button"
            aria-label="Cancelar"
            onClick={onCancelRename}
            className="text-xs text-(--color-ink-muted) hover:text-(--color-ink)"
          >
            ✕
          </button>
        </form>
      ) : (
        <div
          className={`flex items-center rounded-(--radius-md) transition ${
            active
              ? "bg-(--color-accent-2)/15 ring-1 ring-inset ring-(--color-accent-2)/40"
              : "hover:bg-(--color-surface-raised)"
          }`}
        >
          <button
            type="button"
            data-testid="conversation-item"
            data-active={active ? "true" : "false"}
            data-pinned={pinned ? "true" : "false"}
            onClick={() => onSelect(conv.id)}
            aria-current={active ? "true" : undefined}
            title={conv.title}
            className={`min-w-0 flex-1 truncate px-3 py-2 text-left text-sm transition ${
              active
                ? "text-(--color-ink)"
                : "text-(--color-ink-muted) hover:text-(--color-ink)"
            }`}
          >
            {conv.title}
          </button>
          <button
            type="button"
            data-testid="conversation-menu"
            aria-label={`Acciones de ${conv.title}`}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={(e) => {
              e.stopPropagation();
              onToggleMenu(conv.id);
            }}
            className="mr-1 rounded-(--radius-md) px-2 py-1 text-sm text-(--color-ink-muted) transition hover:bg-(--color-surface-raised) hover:text-(--color-ink)"
          >
            ⋯
          </button>
        </div>
      )}

      {menuOpen ? (
        <div
          role="menu"
          data-testid="conversation-menu-popover"
          className="absolute right-2 top-full z-20 mt-1 flex min-w-40 flex-col rounded-(--radius-md) border border-(--color-border) bg-(--color-surface) py-1 shadow-lg"
        >
          <button
            type="button"
            role="menuitem"
            data-testid="conversation-rename-action"
            aria-label={`Renombrar ${conv.title}`}
            onClick={(e) => {
              e.stopPropagation();
              onStartRename(conv.id);
            }}
            className="px-3 py-1.5 text-left text-sm text-(--color-ink) transition hover:bg-(--color-surface-raised)"
          >
            Renombrar
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="conversation-pin-action"
            aria-label={pinned ? `Desfijar ${conv.title}` : `Fijar ${conv.title}`}
            onClick={(e) => {
              e.stopPropagation();
              onTogglePin(conv.id, !pinned);
            }}
            className="px-3 py-1.5 text-left text-sm text-(--color-ink) transition hover:bg-(--color-surface-raised)"
          >
            {pinned ? "Desfijar" : "Fijar"}
          </button>
        </div>
      ) : null}
    </li>
  );
}

export function Sidebar({
  conversations,
  activeId,
  onSelect,
  onNewChat,
  collapsed,
  onToggleCollapse,
  onRename,
  onTogglePin,
}: SidebarProps) {
  // Which conversation's ⋯ menu is open (one at a time).
  const [menuOpenId, setMenuOpenId] = useState<string | null>(null);
  // Which conversation's title is being edited inline.
  const [editingId, setEditingId] = useState<string | null>(null);
  const railRef = useRef<HTMLElement>(null);

  const pinned = conversations.filter((c) => c.pinned === true);
  const unpinned = conversations.filter((c) => c.pinned !== true);

  // Close the open menu on an outside click or Escape.
  useEffect(() => {
    if (!menuOpenId) return;
    function onPointerDown(e: PointerEvent) {
      const target = e.target as Node;
      if (railRef.current && !railRef.current.contains(target)) {
        setMenuOpenId(null);
      }
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setMenuOpenId(null);
    }
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpenId]);

  function handleSaveRename(id: string, title: string) {
    const trimmed = title.trim();
    setEditingId(null);
    if (trimmed.length === 0) return;
    onRename(id, trimmed);
  }

  function startRename(id: string) {
    setMenuOpenId(null);
    setEditingId(id);
  }

  const itemProps = {
    onSelect,
    onTogglePin,
    menuOpenId,
    onToggleMenu: setMenuOpenId,
    editingId,
    onStartRename: startRename,
    onCancelRename: () => setEditingId(null),
    onSaveRename: handleSaveRename,
  };

  return (
    <aside
      data-testid="sidebar"
      aria-label="Conversaciones"
      className={`flex h-full shrink-0 flex-col border-r border-(--color-border) bg-(--color-surface) ${
        collapsed ? "w-16" : "w-72"
      }`}
    >
      {/* Header: title + collapse toggle. */}
      <div className="flex items-center justify-between gap-2 p-3">
        {!collapsed ? (
          <span className="font-display text-sm font-semibold tracking-tight text-(--color-ink)">
            Conversaciones
          </span>
        ) : null}
        <button
          type="button"
          onClick={onToggleCollapse}
          aria-label={collapsed ? "Expandir barra lateral" : "Colapsar barra lateral"}
          aria-expanded={!collapsed}
          className="rounded-(--radius-md) border border-(--color-border) size-10 text-base text-(--color-ink) transition hover:border-(--color-accent-2)/40 hover:text-(--color-ink)"
        >
          {collapsed ? "»" : "«"}
        </button>
      </div>

      {/* Nuevo chat — secondary (purple) accent. */}
      <div className="px-3 pb-2">
        <button
          type="button"
          data-testid="sidebar-new-chat"
          onClick={onNewChat}
          className="w-full min-h-11 rounded-(--radius-md) bg-(--color-accent-2-strong) px-3 text-[0.9375rem] font-semibold text-(--color-accent-2-ink) transition hover:brightness-110 active:scale-[.98]"
        >
          {collapsed ? "+" : "Nuevo chat"}
        </button>
      </div>

      {/* Conversation list — independent scroll. */}
      <nav
        ref={railRef}
        className="flex-1 overflow-y-auto px-2 py-2"
        aria-label="Lista de conversaciones"
      >
        {collapsed ? (
          // Icon rail: no day headers, just a compact dot per conversation.
          <ul className="flex flex-col gap-1">
            {conversations.map((conv) => (
              <ConversationItem
                key={conv.id}
                conv={conv}
                active={conv.id === activeId}
                collapsed
                {...itemProps}
              />
            ))}
          </ul>
        ) : (
          <div className="flex flex-col gap-1">
            {/* Fijados — pinned chats float to the top and are NOT repeated
                in the day groups below. */}
            {pinned.length > 0 ? (
              <section data-testid="conversations-pinned" aria-label="Fijados">
                <h3 className="px-3 pt-1 pb-0.5 text-[0.8125rem] font-semibold text-(--color-accent-2)">
                  Fijados
                </h3>
                <ul className="flex flex-col gap-1">
                  {pinned.map((conv) => (
                    <ConversationItem
                      key={conv.id}
                      conv={conv}
                      active={conv.id === activeId}
                      {...itemProps}
                    />
                  ))}
                </ul>
              </section>
            ) : null}

            {/* Day groups — only the unpinned conversations remain. */}
            {groupByDay(unpinned).map((group) => (
              <div key={group.label} className="flex flex-col gap-1">
                <h3 className="px-3 pt-1 pb-0.5 text-[0.8125rem] font-semibold text-(--color-ink-muted)">
                  {group.label}
                </h3>
                <ul className="flex flex-col gap-1">
                  {group.conversations.map((conv) => (
                    <ConversationItem
                      key={conv.id}
                      conv={conv}
                      active={conv.id === activeId}
                      {...itemProps}
                    />
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </nav>

    </aside>
  );
}

export default Sidebar;