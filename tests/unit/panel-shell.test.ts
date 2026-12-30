/**
 * Unit tests for the ChatFlow IA panel shell — `src/styles/panel.css`,
 * `src/layouts/PanelLayout.astro`, the four shell components and the 9 stub
 * routes.
 *
 * Spec coverage (change `chatflow-ia-panel`):
 *   - panel-shell / Navigation chrome — "9 SSR routes MUST share PanelLayout:
 *     88px rail (Conversaciones, Dashboard, Pedidos, Memoria, Productos,
 *     Flujos, Configuración, avatar), active highlight, amber dot while
 *     escalations pend."
 *   - Cross-cutting / Non-persistence and isolation — the panel ships its own
 *     stylesheet; the customer chat at `/` (global.css, dark theme) stays
 *     untouched.
 *   - Cross-cutting / Responsive contract — the ported stylesheet keeps the
 *     mockups' mobile patterns: `.mbar` topbar, `.mdrawer` drawer (≤320px,
 *     86vw), `.rt` tables→cards via `td[data-label]`, sticky composer, and
 *     the 1200/760px breakpoints.
 *
 * Why file-content assertions (and not rendering): `.astro` files cannot be
 * rendered inside the `unit` vitest project (node env, no Astro runtime), and
 * `.astro` files are coverage-exempt per vitest.config.ts. The shell contract
 * is therefore enforced textually: `panel.css` must be a VERBATIM port of the
 * mockups' shared `<style>` block (mockup lines 8–288, INCLUDING the tiny
 * `body{margin:0}` reset at line 8 — see design-validation correction #3), the
 * layout must wire the global stylesheet + Google Fonts + props/slots, and
 * every route must mount the layout with the right `active` key.
 *
 * The assertions below pin exact substrings of the mockup CSS on purpose:
 * fidelity by construction is the design decision (D2), so drift from the
 * mockup stylesheet must FAIL this suite.
 *
 * Task mapping: 1.1 (RED) / 1.2 (GREEN) — Phase 1: Shell (WU1).
 */

import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { NAV_ITEMS } from "@/components/panel/shell/icons";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

const read = (rel: string): string => readFileSync(ROOT + rel, "utf8");
const exists = (rel: string): boolean => existsSync(ROOT + rel);

// ----------------------------------------------------------------------------
// panel.css — verbatim port of the mockups' shared <style> block.
// ----------------------------------------------------------------------------

describe("panel-shell — src/styles/panel.css (verbatim mockup port)", () => {
  const css = read("src/styles/panel.css");

  it("includes the tiny body{margin:0} reset from mockup line 8", () => {
    // Design-validation correction #3: mockup line 8 is a separate
    // <style>body{margin:0}</style> BEFORE the big shared block — the port
    // must include it, not just the big block.
    expect(css).toContain("body{margin:0}");
  });

  it("keeps the big-block body rule with Plus Jakarta Sans + light canvas", () => {
    expect(css).toContain(
      "body{margin:0;font-family:'Plus Jakarta Sans Variable',system-ui,sans-serif;color:#0F1F18;background:#F3F5F2",
    );
  });

  it.each([
    // [selector-prefix, what it proves]
    [".rail{width:88px", "88px rail from the mockup shell"],
    [".nav{width:52px;height:52px", "rail nav item sizing"],
    [".nav .dot{position:absolute", "escalation dot hook"],
    ["background:#F5B544", "amber escalation dot color"],
    [".mbar{display:none", "mobile topbar hidden on desktop"],
    [".mdrawer{position:fixed;top:0;left:0;bottom:0", "hamburger drawer panel"],
    ["width:min(320px,86vw)", "drawer ≤320px / 86vw width contract"],
    [".k4{display:grid;grid-template-columns:repeat(4,minmax(0,1fr))", "KPI grid"],
    [".three{display:grid;grid-template-columns:240px minmax(0,1fr) 340px", "3-column layout"],
    [".tip{border:1.5px dashed #A994F0", "violet AI tip card"],
    [".composer{border-top:1px solid #E3E8E4", "chat composer"],
    [".inbox{display:grid;grid-template-columns:340px minmax(0,1fr) 360px", "inbox 3-col grid"],
    [".pcard{background:#fff", "product card"],
    [".branch{display:grid", "flow branch grid"],
    ["@media (max-width:1200px)", "tablet breakpoint"],
    ["@media (max-width:760px)", "mobile breakpoint"],
    [".rt td[data-label]::before", "tables→cards mobile pattern"],
    ["table.rt{min-width:0}", "mobile table resets min-width"],
  ])("ports %s (%s)", (fragment, _what) => {
    expect(css).toContain(fragment);
  });
});

// ----------------------------------------------------------------------------
// PanelLayout — global stylesheet, fonts, props, mbar-action slot.
// ----------------------------------------------------------------------------

describe("panel-shell — src/layouts/PanelLayout.astro", () => {
  const layout = read("src/layouts/PanelLayout.astro");

  it("imports panel.css globally (unscoped, so islands inherit it)", () => {
    expect(layout).toContain('import "../styles/panel.css"');
  });

  it("loads Plus Jakarta Sans 400–800 + JetBrains Mono 500/700 from local files", () => {
    expect(layout).toContain("@fontsource-variable/plus-jakarta-sans");
    expect(layout).toContain("@fontsource-variable/jetbrains-mono");
  });

  it("declares the active/title/sub props and the escalations dot logic", () => {
    expect(layout).toContain("active");
    expect(layout).toContain("title");
    expect(layout).toContain("sub");
    expect(layout).toContain("escalationsPending");
  });

  it("defines the mbar-action slot for per-screen mobile topbar actions", () => {
    // Astro named slots are declared with `name=` in the layout; pages fill
    // them by putting `slot="mbar-action"` on an element.
    expect(layout).toContain('name="mbar-action"');
  });

  it("renders the shell + content + mbar structure from the mockups", () => {
    expect(layout).toContain("shell");
    expect(layout).toContain('class="content"');
    expect(layout).toContain('class="mbar"');
  });
});

// ----------------------------------------------------------------------------
// Shell components — NavRail, MobileDrawer, PanelPageHeader, TopTabs.
// ----------------------------------------------------------------------------

describe("panel-shell — NavRail.astro", () => {
  const nav = read("src/components/panel/shell/NavRail.astro");

  it("NAV_ITEMS lists the mockup sections with the 9 panel routes", () => {
    // The rail renders from this shared data — asserting it pins the real
    // navigation contract (labels + hrefs), not template literals.
    expect(NAV_ITEMS.map((item) => item.label)).toEqual([
      "Conversaciones",
      "Dashboard",
      "Pedidos y carritos",
      "Memoria de la IA",
      "Productos",
      "Flujos",
    ]);
    expect(NAV_ITEMS.map((item) => item.href)).toEqual([
      "/conversaciones",
      "/dashboard",
      "/pedidos",
      "/memoria/tienda",
      "/productos",
      "/flujos",
    ]);
  });

  it("renders the rail from NAV_ITEMS/NAV_ICONS plus Configuración and the NT avatar", () => {
    expect(nav).toContain('<nav class="rail"');
    expect(nav).toContain("NAV_ITEMS");
    expect(nav).toContain("NAV_ICONS");
    expect(nav).toContain('href="/configuracion"');
    expect(nav).toContain('aria-label="Configuración"');
    expect(nav).toContain("NT");
  });

  it("marks the active item with aria-current (rail .on highlight)", () => {
    expect(nav).toContain("aria-current");
  });

  it("gates the amber escalation dot behind escalationsPending", () => {
    expect(nav).toContain("escalationsPending");
    expect(nav).toContain('class="dot"');
  });

  it("renders the NT avatar", () => {
    expect(nav).toContain("NT");
  });
});

describe("panel-shell — MobileDrawer.astro", () => {
  const drawer = read("src/components/panel/shell/MobileDrawer.astro");

  it("uses the native <details> pattern from the mockups (zero JS)", () => {
    expect(drawer).toContain('<details class="menu">');
  });

  it("keeps the dark header with the 'IA respondiendo en 2 canales' chip", () => {
    expect(drawer).toContain("mhead");
    expect(drawer).toContain("IA respondiendo en 2 canales");
  });

  it("lists links with counters, Memoria sub-links and the Cuenta group", () => {
    expect(drawer).toContain("Conversaciones");
    expect(drawer).toContain("Pedidos y carritos");
    expect(drawer).toContain("Tienda");
    expect(drawer).toContain("Por cliente");
    expect(drawer).toContain("Personalidad y reglas");
    expect(drawer).toContain("Cuenta");
  });

  it("keeps the user/role footer from the mockups", () => {
    expect(drawer).toContain("Nicolás Tobar");
    expect(drawer).toContain("Administrador");
  });

  it("marks the active link with aria-current", () => {
    expect(drawer).toContain("aria-current");
  });
});

describe("panel-shell — PanelPageHeader.astro", () => {
  const header = read("src/components/panel/shell/PanelPageHeader.astro");

  it("renders the mockup .head/.title/.sub structure", () => {
    expect(header).toContain('class="head"');
    expect(header).toContain('class="title"');
    expect(header).toContain('class="sub"');
  });

  it("declares the actions slot", () => {
    expect(header).toContain('name="actions"');
  });
});

describe("panel-shell — TopTabs.astro", () => {
  const tabs = read("src/components/panel/shell/TopTabs.astro");

  it("renders the mockup .tabs/.tab navigation", () => {
    expect(tabs).toContain('class="tabs"');
    expect(tabs).toContain('"tab"');
  });

  it("marks the active tab with aria-current", () => {
    expect(tabs).toContain("aria-current");
  });
});

// ----------------------------------------------------------------------------
// The 9 stub routes — every page mounts PanelLayout with the right active key.
// ----------------------------------------------------------------------------

interface PageSpec {
  file: string;
  active: string;
  title: string;
}

const PAGES: PageSpec[] = [
  { file: "src/pages/conversaciones.astro", active: "conversaciones", title: "Conversaciones" },
  { file: "src/pages/dashboard.astro", active: "dashboard", title: "Dashboard" },
  { file: "src/pages/pedidos.astro", active: "pedidos", title: "Pedidos y carritos" },
  { file: "src/pages/memoria/tienda.astro", active: "memoria-tienda", title: "Memoria de la IA" },
  { file: "src/pages/memoria/clientes.astro", active: "memoria-clientes", title: "Memoria de la IA" },
  { file: "src/pages/memoria/reglas.astro", active: "memoria-reglas", title: "Memoria de la IA" },
  { file: "src/pages/productos.astro", active: "productos", title: "Productos" },
  { file: "src/pages/flujos.astro", active: "flujos", title: "Flujos" },
  { file: "src/pages/configuracion.astro", active: "configuracion", title: "Configuración" },
];

describe("panel-shell — 9 stub routes mount PanelLayout + PanelPageHeader", () => {
  it.each(PAGES)("%file", ({ file, active, title }) => {
    expect(exists(file), `${file} must exist`).toBe(true);
    const page = read(file);
    expect(page).toContain("PanelLayout");
    expect(page).toContain("PanelPageHeader");
    expect(page).toContain(`active="${active}"`);
    expect(page).toContain(title);
  });

  it("conversaciones uses the fixed shell variant (mockup: shell fixed, 100vh)", () => {
    const page = read("src/pages/conversaciones.astro");
    expect(page).toMatch(/fixed( |\{|>)/);
  });

  it("memoria pages render the TopTabs with the three memory sections", () => {
    const tienda = read("src/pages/memoria/tienda.astro");
    expect(tienda).toContain("TopTabs");
    expect(tienda).toContain("Conocimiento de la tienda");
    expect(tienda).toContain("Memoria por cliente");
    expect(tienda).toContain("Personalidad y reglas");
  });
});
