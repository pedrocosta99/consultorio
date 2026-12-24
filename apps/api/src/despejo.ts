/**
 * Conteúdo do banco inteiro como dados (JSON), independente do servidor: é o que vai dentro
 * do backup `.cofre` e o formato comum da importação (Postgres ou o SQLite antigo).
 *
 * Usa a conexão do dono das tabelas, então leva TODOS os consultórios. Só serve para a versão
 * local; na nuvem, backup é do Cloud SQL (e a exportação por cliente vem na Fase 7).
 */
import { asc, getTableColumns, sql } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";
import type { Db } from "./db/conexao";
import * as t from "./db/schema";
import { ErroDominio } from "./servico";

/**
 * Na ordem de gravação: quem é referenciado vem antes. A integração com o Google fica por
 * último, para os triggers não enfileirarem tudo o que está sendo importado.
 */
export const TABELAS = {
  consultorios: t.consultorios,
  usuarios: t.usuarios,
  membros: t.membros,
  convites: t.convites,
  preferencias: t.preferencias,
  configuracoes: t.configuracoes,
  contas: t.contas,
  pacientes: t.pacientes,
  contratos: t.contratos,
  sessoes: t.sessoes,
  pagamentos: t.pagamentos,
  pagamento_sessoes: t.pagamentoSessoes,
  feriados: t.feriados,
  notas: t.notas,
  lancamentos: t.lancamentos,
  compromissos: t.compromissos,
  compromissos_excecoes: t.compromissosExcecoes,
  cotacoes: t.cotacoes,
  acessos: t.acessos,
  integracoes_google: t.integracoesGoogle,
  eventos_agenda: t.eventosAgenda,
  fila_saida: t.filaSaida,
} satisfies Record<string, PgTable>;

export type NomeTabela = keyof typeof TABELAS;
type Linha = Record<string, unknown>;

export interface Despejo {
  formato: "consultorio-pg";
  /** Quantas migrações o banco de origem tinha. */
  migracoes: number;
  tabelas: Partial<Record<NomeTabela, Linha[]>>;
}

/** Colunas numeradas pelo banco: definem a ordem e são refeitas na gravação. */
const numeradas = (tabela: PgTable) => Object.entries(getTableColumns(tabela)).filter(([, c]) => c.generatedIdentity);

export async function versaoEsquema(db: Db): Promise<number> {
  const r = await db.execute(sql`select count(*)::int as n from drizzle.__drizzle_migrations`);
  return (r as unknown as { rows: { n: number }[] }).rows[0]!.n;
}

/** Lê tudo de uma mesma fotografia do banco. */
export function despejar(db: Db): Promise<Despejo> {
  return db.transaction(
    async (tx) => {
      const tabelas: Despejo["tabelas"] = {};
      for (const [nome, tabela] of Object.entries(TABELAS) as [NomeTabela, PgTable][]) {
        tabelas[nome] = await tx
          .select()
          .from(tabela)
          .orderBy(...numeradas(tabela).map(([, c]) => asc(c)));
      }
      return { formato: "consultorio-pg", migracoes: await versaoEsquema(tx as unknown as Db), tabelas };
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
}

/** Troca TODO o conteúdo do banco pelo do despejo. Se algo falhar, nada muda. */
export async function carregar(db: Db, d: Despejo): Promise<void> {
  if (d?.formato !== "consultorio-pg" || !d.tabelas?.membros?.length) throw new ErroDominio(400, "O backup não é um banco válido do app.");
  if (d.migracoes > (await versaoEsquema(db))) throw new ErroDominio(409, "O backup é de uma versão mais nova do app. Atualize o app antes de importar.");
  await db.transaction(async (tx) => {
    // Todas as outras tabelas dependem destas duas.
    await tx.execute(sql`truncate consultorios, usuarios restart identity cascade`);
    for (const [nome, tabela] of Object.entries(TABELAS) as [NomeTabela, PgTable][]) {
      const fora = new Set(numeradas(tabela).map(([k]) => k));
      const linhas = (d.tabelas[nome] ?? []).map((l) => Object.fromEntries(Object.entries(l).filter(([k]) => !fora.has(k))));
      try {
        for (let i = 0; i < linhas.length; i += 1000) await tx.insert(tabela).values(linhas.slice(i, i + 1000));
      } catch {
        // SIGILO: o erro do banco traz os valores da linha; não repassa.
        throw new ErroDominio(400, `Não deu para importar: há dados inválidos na tabela "${nome}". Nada foi alterado.`);
      }
    }
  });
}
