/**
 * Inline SVG icon strings for the panel shell (mockup-verbatim, stroke 1.8).
 *
 * The mockups repeat the same icons in the rail, the mobile drawer and the
 * mbar title; centralizing them keeps the three surfaces in sync. Stored as
 * raw strings and injected with `<Fragment set:html={...} />` because Astro
 * components cannot export JSX constants.
 *
 * This file is plain data for `.astro` shells — it is intentionally NOT a
 * React module and stays outside the vitest coverage globs (the components
 * coverage glob only matches `.tsx` files).
 */

export const NAV_ICONS: Record<string, string> = {
	logo: `<svg class="ic" viewBox="0 0 24 24" style="width: 26px; height: 26px; stroke-width: 2.2"><path d="M4 20l1.3-4A8 8 0 1 1 8 18.7z"/><path d="M12 8.5l.9 2.2 2.2.9-2.2.9-.9 2.2-.9-2.2-2.2-.9 2.2-.9z"/></svg>`,
	logoSm: `<svg class="ic" viewBox="0 0 24 24" style="width: 18px; height: 18px; stroke-width: 2.2"><path d="M4 20l1.3-4A8 8 0 1 1 8 18.7z"/><path d="M12 8.5l.9 2.2 2.2.9-2.2.9-.9 2.2-.9-2.2-2.2-.9 2.2-.9z"/></svg>`,
	logoXs: `<svg class="ic" viewBox="0 0 24 24" style="width: 16px; height: 16px; stroke-width: 2.2"><path d="M4 20l1.3-4A8 8 0 1 1 8 18.7z"/><path d="M12 8.5l.9 2.2 2.2.9-2.2.9-.9 2.2-.9-2.2-2.2-.9 2.2-.9z"/></svg>`,
	conversaciones: `<svg class="ic" viewBox="0 0 24 24"><path d="M4 5h16v11H9l-5 4z"/></svg>`,
	dashboard: `<svg class="ic" viewBox="0 0 24 24"><path d="M5 20V11M12 20V5M19 20v-6"/></svg>`,
	pedidos: `<svg class="ic" viewBox="0 0 24 24"><path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/></svg>`,
	memoria: `<svg class="ic" viewBox="0 0 24 24"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 16l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/></svg>`,
	productos: `<svg class="ic" viewBox="0 0 24 24"><path d="M3 7l9-4 9 4v10l-9 4-9-4z"/><path d="M3 7l9 4 9-4M12 11v10"/></svg>`,
	flujos: `<svg class="ic" viewBox="0 0 24 24"><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.5v3a4 4 0 0 0 4 4h5.5"/></svg>`,
	configuracion: `<svg class="ic" viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9L7 7M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/></svg>`,
	menu: `<svg class="ic" viewBox="0 0 24 24"><path d="M4 7h16M4 12h16M4 17h16"/></svg>`,
	bell: `<svg class="ic" viewBox="0 0 24 24"><path d="M6 16v-5a6 6 0 0 1 12 0v5l2 2H4z"/><path d="M10 20a2 2 0 0 0 4 0"/></svg>`,
};

export interface NavItem {
	key: string;
	href: string;
	label: string;
}

/** Rail order per mockups: Conversaciones → Flujos, spacer, Configuración. */
export const NAV_ITEMS: NavItem[] = [
	{ key: "conversaciones", href: "/conversaciones", label: "Conversaciones" },
	{ key: "dashboard", href: "/dashboard", label: "Dashboard" },
	{ key: "pedidos", href: "/pedidos", label: "Pedidos y carritos" },
	{ key: "memoria", href: "/memoria/tienda", label: "Memoria de la IA" },
	{ key: "productos", href: "/productos", label: "Productos" },
	{ key: "flujos", href: "/flujos", label: "Flujos" },
];

/**
 * Mobile mbar title icon per mockup: Conversaciones uses the brand logo,
 * every other section uses its own nav icon.
 */
export function mbarIconKey(active: string): string {
	if (active === "conversaciones" || active === "") return "logo";
	if (active.startsWith("memoria")) return "memoria";
	if (active in NAV_ICONS) return active;
	return "logo";
}
