// Abre la app con datos inventados: sin base de datos, claves ni internet para la IA.
// `npm run demo` la abre en desarrollo; `npm run demo -- --build`, compilada.
import { spawnSync } from "node:child_process";

const env = { ...process.env, PORT: process.env.PORT ?? "4321" };
const correr = (args) => {
  const { status } = spawnSync(process.execPath, args, { stdio: "inherit", env });
  if (status) process.exit(status);
};
const astro = "node_modules/astro/bin/astro.mjs";
if (process.argv.includes("--build")) {
  correr([astro, "build"]);
  correr(["dist/server/entry.mjs"]);
} else correr([astro, "dev", "--port", env.PORT]);
