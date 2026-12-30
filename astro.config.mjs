// @ts-check
import { defineConfig } from "astro/config";

import react from "@astrojs/react";
import node from "@astrojs/node";
import tailwindcss from "@tailwindcss/vite";

// https://astro.build/config
// Single-process SSR: API routes under `src/pages/api/*` are rendered by the
// Node adapter at request time; the React island hydrates client-side per
// `client:visible`. One Node process serves both UI and API in production.
export default defineConfig({
  output: "server",
  adapter: node({ mode: "standalone" }),
  integrations: [react()],
  vite: {
    plugins: [tailwindcss()],
  },
});