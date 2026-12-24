/**
 * Leitura do banco antigo (SQLite, até a Fase 6.1): só para importar para o Postgres.
 * Trabalha numa cópia temporária; o arquivo original nunca é alterado.
 */
import fs from "node:fs";
import path from "node:path";
import { getTableColumns } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import type { PgTable } from "drizzle-orm/pg-core";
// "better-sqlite3" é um alias para better-sqlite3-multiple-ciphers (package.json).
import Database from "better-sqlite3";
import { TABELAS, type Despejo, type NomeTabela } from "./despejo";
import { pastaDados } from "./infra/config";
import { CONSULTORIO_LOCAL, ErroDominio } from "./servico";

const PASTA_MIGRACOES = path.resolve(import.meta.dirname, "../drizzle-sqlite");
const CABECALHO = Buffer.from("SQLite format 3\0", "latin1");

export const ehSqlite = (b: Buffer) => b.subarray(0, 16).equals(CABECALHO);

function comPastaTemporaria<T>(fn: (pasta: string) => T): T {
  fs.mkdirSync(pastaDados(), { recursive: true });
  const pasta = fs.mkdtempSync(path.join(pastaDados(), ".importando-")); // só o dono lê (0700)
  try {
    return fn(pasta);
  } finally {
    fs.rmSync(pasta, { recursive: true, force: true });
  }
}

/** Banco SQLite de dentro de um `.cofre` antigo. */
export function lerSqlite(conteudo: Buffer): Despejo {
  return comPastaTemporaria((pasta) => {
    const copia = path.join(pasta, "copia.db");
    fs.writeFileSync(copia, conteudo, { mode: 0o600 });
    return ler(copia);
  });
}

/** Arquivo `.db` em uso: copia com VACUUM INTO, para incluir o que ainda está no `-wal`. */
export function lerArquivoSqlite(arquivo: string): Despejo {
  const fd = fs.openSync(arquivo, "r");
  const inicio = Buffer.alloc(16);
  try {
    fs.readSync(fd, inicio, 0, 16, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (!ehSqlite(inicio)) throw new ErroDominio(400, "O arquivo não é um banco do app (ou é de uma versão antiga com PIN, cifrada).");
  return comPastaTemporaria((pasta) => {
    const copia = path.join(pasta, "copia.db");
    const original = new Database(arquivo, { readonly: true });
    try {
      original.prepare("VACUUM INTO ?").run(copia);
    } finally {
      original.close();
    }
    return ler(copia);
  });
}

/** Tabelas criadas depois da troca para o Postgres (login, Fase 6.3). */
const SO_NO_POSTGRES = new Set<NomeTabela>(["convites", "preferencias"]);

function ler(copia: string): Despejo {
  let sqlite: Database.Database | undefined;
  try {
    sqlite = new Database(copia);
    const { integrity_check: ok } = sqlite.prepare("pragma integrity_check").get() as { integrity_check: string };
    const meta = sqlite.prepare("select 1 from meta_sistema where chave = 'dispositivo_id'").get();
    if (ok !== "ok" || !meta) throw new ErroDominio(400, "O backup não passou na verificação de integridade.");
    // Backups de versões anteriores: leva a cópia até o último esquema do SQLite.
    migrate(drizzle(sqlite), { migrationsFolder: PASTA_MIGRACOES });
    const tabelas: Despejo["tabelas"] = {};
    for (const [nome, tabela] of Object.entries(TABELAS) as [NomeTabela, PgTable][]) {
      if (SO_NO_POSTGRES.has(nome)) continue;
      const linhas = sqlite.prepare(`select * from "${nome}" order by rowid`).all() as Record<string, unknown>[];
      tabelas[nome] = linhas.map((l) => converter(tabela, l));
    }
    return { formato: "consultorio-pg", migracoes: 0, tabelas };
  } catch (e) {
    throw e instanceof ErroDominio ? e : new ErroDominio(400, "O backup não é um banco válido do app.");
  } finally {
    sqlite?.close();
  }
}

/** Nomes de coluna → campos do schema; 0/1 → booleano; texto JSON → valor. */
function converter(tabela: PgTable, linha: Record<string, unknown>): Record<string, unknown> {
  const r: Record<string, unknown> = {};
  for (const [campo, c] of Object.entries(getTableColumns(tabela))) {
    const v = linha[c.name];
    if (campo === "consultorioId") r[campo] = v ?? CONSULTORIO_LOCAL;
    else if (v === undefined) continue;
    else if (v !== null && c.dataType === "boolean") r[campo] = v === 1;
    else if (v !== null && c.dataType === "json") r[campo] = JSON.parse(v as string);
    else r[campo] = v;
  }
  return r;
}
