/**
 * Compila a API para a imagem (`dist/api/*.js`), sem depender do tsx nem do código-fonte.
 * A pasta dist/api fica à mesma distância de `drizzle/` que src/db, de onde saem as migrações.
 */
import fs from "node:fs";
import path from "node:path";
import { build } from "esbuild";

const raiz = path.resolve(import.meta.dirname, "..");
const dist = path.join(raiz, "dist");
fs.rmSync(dist, { recursive: true, force: true });
await build({
  absWorkingDir: raiz,
  entryPoints: ["src/index.ts", "src/convidar.ts", "src/importar.ts"],
  outdir: "dist/api",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  // Nativo, ou só dos testes: ficam em node_modules (o PGlite não vai para a imagem).
  external: ["better-sqlite3", "@electric-sql/pglite", "@electric-sql/pglite/*", "drizzle-orm/pglite", "pg-native"],
  banner: { js: 'import { createRequire as criarRequire } from "node:module"; const require = criarRequire(import.meta.url);' },
  logLevel: "warning",
});
// `legado.ts` procura o esquema antigo em ../drizzle-sqlite.
fs.cpSync(path.join(raiz, "drizzle-sqlite"), path.join(dist, "drizzle-sqlite"), { recursive: true });
