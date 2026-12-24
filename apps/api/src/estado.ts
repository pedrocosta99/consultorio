/**
 * Banco aberto pelo processo da API. Uso local, sem tela de acesso: o banco é
 * aberto na primeira chamada e fica aberto.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { abrirBanco, noConsultorio, type Banco, type Db } from "./db/conexao";
import * as t from "./db/schema";
import { pastaDados, urlBanco } from "./infra/config";
import { log } from "./infra/log";
import { agora } from "./infra/relogio";
import { semearFicticio } from "./seed";
import { CONSULTORIO_LOCAL, criarConta, ErroDominio, garantirSessoes } from "./servico";

let banco: Promise<Banco> | null = null;

async function abrir(): Promise<Banco> {
  let b: Banco;
  try {
    b = await abrirBanco(urlBanco());
  } catch (e) {
    const codigo = (e as { code?: string }).code ?? (e as { cause?: { code?: string } }).cause?.code;
    if (codigo === "ECONNREFUSED") throw new ErroDominio(503, "O banco não está no ar. Rode `pnpm db:subir` e recarregue a página.");
    throw e;
  }
  try {
    await b.db
      .insert(t.metaSistema)
      .values([
        { chave: "dispositivo_id", valor: randomBytes(8).toString("hex") },
        { chave: "criado_em", valor: new Date().toISOString() },
      ])
      .onConflictDoNothing();
    const vazio = await noConsultorio(b.db, CONSULTORIO_LOCAL, async (db) => {
      await prepararConsultorio(db);
      return (await contarPacientes(db)) === 0;
    });
    if (vazio && fs.existsSync(path.join(pastaDados(), "consultorio.db"))) {
      log("info", "banco_antigo_encontrado", { dica: "O Postgres está vazio e há um banco SQLite em data/consultorio.db. Para trazer os dados: pnpm importar data/consultorio.db" });
    }
  } catch (e) {
    await b.fechar();
    throw e;
  }
  return b;
}

/** Conta padrão (se não houver nenhuma) e sessões das próximas semanas. */
export async function prepararConsultorio(db: Db) {
  if (!(await db.select({ id: t.contas.id }).from(t.contas).limit(1)).length) {
    await criarConta(db, { nome: "Conta corrente", instituicao: "Banco", pais: "BR", moeda: "BRL", tipo: "corrente" });
  }
  await garantirSessoes(db, agora());
}

export function bancoAtual(): Promise<Banco> {
  // Se a abertura falhar, a próxima chamada tenta de novo.
  banco ??= abrir().catch((e) => {
    banco = null;
    throw e;
  });
  return banco;
}

export async function contarPacientes(db: Db): Promise<number> {
  return (await db.select({ n: sql<number>`count(*)::int` }).from(t.pacientes))[0]!.n;
}

/** Carrega os dados fictícios — só com o banco sem pacientes. */
export async function carregarFicticio(db: Db): Promise<void> {
  if ((await contarPacientes(db)) > 0) throw new ErroDominio(409, "Já há pacientes cadastrados. Os dados fictícios só entram num banco vazio.");
  await db.delete(t.contas); // a conta padrão dá lugar às contas fictícias
  await semearFicticio(db, agora());
  await garantirSessoes(db, agora());
}

export async function fecharBanco() {
  const b = banco;
  banco = null;
  if (b) await (await b).fechar();
}
