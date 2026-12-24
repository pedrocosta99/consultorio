/** Banco para testes: Postgres embutido em memória, já dentro do consultório local e com o RLS valendo. */
import { sql } from "drizzle-orm";
import { CONSULTORIO_LOCAL } from "../servico";
import { abrirBanco, type Db } from "./conexao";

async function entrar(db: Db) {
  await db.execute(sql`set role consultorio_app`);
  await db.execute(sql`select set_config('app.consultorio_id', ${CONSULTORIO_LOCAL}, false)`);
}

export async function bancoDeTeste(): Promise<Db> {
  const { db } = await abrirBanco("pglite:memoria");
  await entrar(db);
  return db;
}

/** Roda como dono das tabelas (sem RLS) e volta ao papel das requisições. */
export async function comoDono<T>(db: Db, fn: () => Promise<T>): Promise<T> {
  await db.execute(sql`reset role`);
  try {
    return await fn();
  } finally {
    await entrar(db);
  }
}

/** Esvazia os dados entre um teste e outro (bem mais rápido do que abrir outro banco). */
export async function limparBanco(db: Db) {
  await comoDono(db, async () => {
    await db.execute(sql`truncate pacientes, contas, feriados, lancamentos, compromissos, cotacoes, acessos, integracoes_google, fila_saida cascade`);
    await db.execute(sql`update configuracoes set moedas = '[]', mensagens = null, horario_atendimento = null`);
  });
}
