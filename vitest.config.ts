/**
 * Vitest — three projects:
 *
 *   unit          pure functions and modules with a simulated database (node)
 *   integration   API routes and scripts, with Supabase and Gemini mocked (node)
 *   components    React components rendered in jsdom
 *
 * Each project has its own Vite server and does not inherit `plugins` or
 * `resolve` from the root, so both are shared through SHARED_PROJECT_CONFIG.
 * The aliases must match `compilerOptions.paths` in `tsconfig.json`.
 *
 * `pnpm test:coverage` requires 70% in the four metrics.
 */

import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

const SRC = fileURLToPath(new URL("./src", import.meta.url));

// Regex-based alias rules — the LONGEST pattern matches first (Vite walks
// the array in order), so `@/lib/schemas` wins over `@/lib` exactly like
// TypeScript's longest-prefix path resolution.
const ALIASES = [
  // Most specific (deepest) patterns first.
  { find: /^@\/components\/(.*)$/, replacement: `${SRC}/components/$1` },
  { find: /^@\/lib\/(.*)$/, replacement: `${SRC}/lib/$1` },
  { find: /^@\/hooks\/(.*)$/, replacement: `${SRC}/hooks/$1` },
  { find: /^@\/styles\/(.*)$/, replacement: `${SRC}/styles/$1` },
  { find: /^@\/(.*)$/, replacement: `${SRC}/$1` },
  // Bare forms (no trailing path).
  { find: /^@\/components$/, replacement: `${SRC}/components` },
  { find: /^@\/lib$/, replacement: `${SRC}/lib` },
  { find: /^@\/hooks$/, replacement: `${SRC}/hooks` },
  { find: /^@\/styles$/, replacement: `${SRC}/styles` },
  { find: /^@$/, replacement: `${SRC}` },
];

/**
 * Per-project Vite-level config. Each project spins up its own Vite server
 * (vitest@3.x project isolation), so root-level `plugins`/`resolve` are NOT
 * inherited — they MUST be declared here.
 */
const SHARED_PROJECT_CONFIG = {
  plugins: () => [react()],
  resolve: { alias: ALIASES },
};

export default defineConfig({
  test: {
    // Workspace projects — each runs as an isolated child process with its
    // own environment. Root config defines shared coverage; per-project
    // config defines env + include glob + setupFiles + plugins + resolve.
    projects: [
      {
        plugins: SHARED_PROJECT_CONFIG.plugins(),
        resolve: SHARED_PROJECT_CONFIG.resolve,
        test: {
          name: "unit",
          // La primera carga del SDK de IA puede superar los 5 s en un equipo ocupado.
          testTimeout: 20_000,
          include: ["tests/unit/**/*.test.ts"],
          environment: "node",
          // Las pruebas cubren la conexión real, con Supabase y Gemini sustituidos.
          env: { MODO: "real" },
        },
      },
      {
        plugins: SHARED_PROJECT_CONFIG.plugins(),
        resolve: SHARED_PROJECT_CONFIG.resolve,
        test: {
          name: "integration",
          include: ["tests/integration/**/*.test.ts"],
          environment: "node",
          // Las pruebas cubren la conexión real, con Supabase y Gemini sustituidos.
          env: {
            MODO: "real",
            GOOGLE_GENERATIVE_AI_API_KEY: "prueba",
            SUPABASE_URL: "http://prueba.invalid",
            SUPABASE_ANON_KEY: "prueba",
            SUPABASE_SERVICE_ROLE_KEY: "prueba",
          },
        },
      },
      {
        plugins: SHARED_PROJECT_CONFIG.plugins(),
        resolve: SHARED_PROJECT_CONFIG.resolve,
        test: {
          name: "components",
          include: ["tests/components/**/*.test.{ts,tsx}"],
          environment: "jsdom",
          // Las pruebas cubren la conexión real, con Supabase y Gemini sustituidos.
          env: { MODO: "real" },
          setupFiles: ["./tests/setup.ts"],
        },
      },
    ],

    // Root-level coverage config applies across all projects. Per the
    // vitest@3.x docs, coverage MUST live at the root when using projects.
    coverage: {
      provider: "v8",
      reporter: ["text", "json", "html"],
      reportsDirectory: "./coverage",

      include: [
        "src/lib/**/*.ts",
        "src/pages/api/**/*.ts",
        "src/components/**/*.tsx",
      ],
      // Schemas and the database client: there is no logic to measure.
      exclude: [
        "src/lib/schemas.ts",
        "src/lib/supabase.ts",
        "src/**/*.d.ts",
        "src/**/index.ts",
      ],

      thresholds: {
        lines: 70,
        functions: 70,
        branches: 70,
        statements: 70,
      },
    },
  },
});
