/**
 * Conexão com o PostgreSQL. `DATABASE_URL` aceita:
 *
 *   postgres://…        servidor de verdade (Docker local; Cloud SQL na nuvem)
 *   pglite:memoria      Postgres embutido, em memória (testes)
 *   pglite:<pasta>      Postgres embutido, gravado numa pasta
 */
import fs from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { migrate as migrarPg } from "drizzle-orm/node-postgres/migrator";
import { migrate as migrarPglite } from "drizzle-orm/pglite/migrator";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { opcoesBanco } from "../infra/config";
import * as schema from "./schema";

/** Banco ou transação: o serviço funciona com os dois. */
export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;
export interface Banco {
  /** Conexão do DONO das tabelas: passa por cima do RLS. Use `noConsultorio` nas requisições. */
  db: Db;
  fechar: () => Promise<void>;
}

const PASTA_MIGRACOES = path.resolve(import.meta.dirname, "../../drizzle");

/** Conecta e aplica as migrações pendentes. */
export async function abrirBanco(url: string): Promise<Banco> {
  if (url.startsWith("pglite:")) {
    const [{ PGlite }, { unaccent }, { drizzle }] = await Promise.all([
      import("@electric-sql/pglite"),
      import("@electric-sql/pglite/contrib/unaccent"),
      import("drizzle-orm/pglite"),
    ]);
    const destino = url.slice("pglite:".length);
    if (destino !== "memoria") fs.mkdirSync(path.dirname(path.resolve(destino)), { recursive: true });
    const cliente = await PGlite.create({ dataDir: destino === "memoria" ? undefined : path.resolve(destino), extensions: { unaccent } });
    const db = drizzle(cliente, { schema });
    await migrarPglite(db, { migrationsFolder: PASTA_MIGRACOES });
    return { db: db as unknown as Db, fechar: () => cliente.close() };
  }
  const [{ default: pg }, { drizzle }] = await Promise.all([import("pg"), import("drizzle-orm/node-postgres")]);
  const pool = new pg.Pool({ ...opcoesBanco(url), max: 10 });
  // Conexão ociosa que cai (ex.: o Postgres reiniciou): o pool abre outra; sem isto o processo morre.
  pool.on("error", () => {});
  const db = drizzle(pool, { schema });
  try {
    await migrarPg(db, { migrationsFolder: PASTA_MIGRACOES });
  } catch (e) {
    await pool.end();
    throw e;
  }
  return { db: db as unknown as Db, fechar: () => pool.end() };
}

/**
 * Roda `fn` numa transação que só enxerga o consultório dado: troca para o papel sem posse
 * das tabelas e define `app.consultorio_id`, usado pelas políticas de RLS. Os dois valem só
 * até o fim da transação, então a conexão volta limpa para o pool.
 *
 * Com `escrita`, as gravações do mesmo consultório entram uma de cada vez. O serviço lê e
 * depois grava (ex.: "a sessão já está paga?"), e sem isso duas chamadas ao mesmo tempo
 * poderiam passar pela mesma checagem.
 */
export function noConsultorio<T>(db: Db, consultorioId: string, fn: (tx: Db) => Promise<T>, { escrita = true } = {}): Promise<T> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`set local role consultorio_app`);
    await tx.execute(sql`select set_config('app.consultorio_id', ${consultorioId}, true)`);
    if (escrita) await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${consultorioId}, 0))`);
    return fn(tx as unknown as Db);
  });
}
