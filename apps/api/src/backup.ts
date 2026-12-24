/**
 * Exportar/importar snapshot cifrado do banco para uma pasta (ex.: a do Google Drive para
 * Desktop). Para a pasta sincronizada só vão cópias cifradas (`.cofre`).
 *
 * Também importa os `.cofre` antigos, que têm um banco SQLite dentro.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { eq } from "drizzle-orm";
import { noConsultorio, type Db } from "./db/conexao";
import * as t from "./db/schema";
import { carregar, despejar, type Despejo } from "./despejo";
import { prepararConsultorio } from "./estado";
import { cifrar, decifrar, lerCabecalho, type MetaSnapshot } from "./infra/cofre";
import { pastaDados } from "./infra/config";
import { ehSqlite, lerSqlite } from "./legado";
import { CONSULTORIO_LOCAL, ErroDominio } from "./servico";

export const MANTER_SNAPSHOTS = 30;
const EXT = ".cofre";

export function resolverPasta(pasta: string): string {
  const p = path.resolve(pasta.trim().replace(/^~(?=$|\/)/, os.homedir()));
  if (!fs.existsSync(p) || !fs.statSync(p).isDirectory()) throw new ErroDominio(400, "Pasta não encontrada neste computador.");
  return p;
}

async function meta(db: Db, chave: string): Promise<string | undefined> {
  return (await db.select().from(t.metaSistema).where(eq(t.metaSistema.chave, chave)))[0]?.valor;
}
async function gravar(db: Db, chave: string, valor: string) {
  await db.insert(t.metaSistema).values({ chave, valor }).onConflictDoUpdate({ target: t.metaSistema.chave, set: { valor } });
}

export async function infoBackup(db: Db) {
  return { pasta: (await meta(db, "pasta_backup")) ?? "", ultimo: (await meta(db, "ultimo_backup")) ?? null };
}

export async function exportar(db: Db, pastaInformada: string, senhaBackup: string): Promise<{ arquivo: string }> {
  const pasta = resolverPasta(pastaInformada);
  const agora = new Date();
  const nome = `consultorio-${agora.toISOString().slice(0, 16).replace(/[:T]/g, "-")}${EXT}`;
  const d = await despejar(db);
  const conteudo = cifrar(Buffer.from(JSON.stringify(d), "utf8"), senhaBackup, {
    versaoEsquema: `pg-${d.migracoes}`,
    dispositivoId: (await meta(db, "dispositivo_id")) ?? "?",
    criadoEm: agora.toISOString(),
  });
  // Grava em .tmp e renomeia: o Drive nunca vê um arquivo pela metade.
  const destino = path.join(pasta, nome);
  fs.writeFileSync(destino + ".tmp", conteudo, { mode: 0o600 });
  fs.renameSync(destino + ".tmp", destino);
  await gravar(db, "pasta_backup", pasta);
  await gravar(db, "ultimo_backup", agora.toISOString());
  // Retenção: mantém os últimos N.
  const todos = listar(pasta);
  for (const velho of todos.slice(MANTER_SNAPSHOTS)) fs.rmSync(path.join(pasta, velho.arquivo), { force: true });
  return { arquivo: nome };
}

type ItemSnapshot = { arquivo: string; tamanho: number; erro?: string } & Partial<MetaSnapshot>;

export function listar(pastaInformada: string): ItemSnapshot[] {
  const pasta = resolverPasta(pastaInformada);
  return fs
    .readdirSync(pasta)
    .filter((f) => f.endsWith(EXT))
    .map((arquivo): ItemSnapshot => {
      const caminho = path.join(pasta, arquivo);
      const tamanho = fs.statSync(caminho).size;
      try {
        return { arquivo, tamanho, ...lerCabecalho(fs.readFileSync(caminho)) };
      } catch (e) {
        return { arquivo, tamanho, erro: e instanceof Error ? e.message : "inválido" };
      }
    })
    .sort((a, b) => (b.criadoEm ?? b.arquivo).localeCompare(a.criadoEm ?? a.arquivo));
}

/** Decifra um snapshot (deste formato ou do antigo, com SQLite dentro). */
export function lerCofre(caminho: string, senhaBackup: string): Despejo {
  const { banco } = decifrar(fs.readFileSync(caminho), senhaBackup);
  if (ehSqlite(banco)) return lerSqlite(banco);
  try {
    return JSON.parse(banco.toString("utf8")) as Despejo;
  } catch {
    throw new ErroDominio(400, "O backup não é um banco válido do app (ou é de uma versão antiga com PIN).");
  }
}

export function lerCofreDaPasta(pastaInformada: string, arquivo: string, senhaBackup: string): Despejo {
  const pasta = resolverPasta(pastaInformada);
  if (path.basename(arquivo) !== arquivo || !arquivo.endsWith(EXT)) throw new ErroDominio(400, "Arquivo inválido.");
  return lerCofre(path.join(pasta, arquivo), senhaBackup);
}

/** Guarda uma cópia do banco atual (volta com `pnpm importar <arquivo>`). */
async function copiaLocal(db: Db): Promise<string> {
  const pasta = path.join(pastaDados(), "backups");
  fs.mkdirSync(pasta, { recursive: true });
  const destino = path.join(pasta, `antes-de-importar-${new Date().toISOString().replace(/[:.]/g, "-")}.json.gz`);
  fs.writeFileSync(destino, gzipSync(JSON.stringify(await despejar(db))), { mode: 0o600 });
  return destino;
}

/** Troca o banco inteiro pelo despejo, com uma cópia do atual antes. Devolve o caminho da cópia. */
export async function substituirTudo(db: Db, d: Despejo): Promise<string> {
  const copia = await copiaLocal(db);
  await carregar(db, d);
  await noConsultorio(db, CONSULTORIO_LOCAL, prepararConsultorio);
  return copia;
}
