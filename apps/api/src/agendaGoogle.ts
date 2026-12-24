/**
 * Integração com o Google Agenda: conexão, preferências e o worker que esvazia a fila
 * de saída (preenchida por triggers; ver a migração 0001).
 *
 * Na versão local tudo é SIMULADO: o `adaptadorSimulado` responde como o Google, mas
 * nada sai da máquina. Na Fase 6.6 entra um adaptador que chama a Calendar API com o
 * refresh token (cifrado com Cloud KMS), sem mudar o resto.
 */
import { randomUUID } from "node:crypto";
import { and, asc, DrizzleQueryError, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import {
  eventoDaSessao,
  eventoDoCompromisso,
  FUSO_CONSULTORIO,
  type Contexto,
  type EventoGoogle,
  type TituloSessao,
} from "@consultorio/shared";
import type { Db } from "./db/conexao";
import * as t from "./db/schema";
import { ErroDominio, listarCompromissos, listarSessoes } from "./servico";

export interface AdaptadorGoogle {
  criar(calendarioId: string, evento: EventoGoogle): Promise<{ id: string; etag: string }>;
  atualizar(calendarioId: string, id: string, evento: EventoGoogle): Promise<{ etag: string }>;
  apagar(calendarioId: string, id: string): Promise<void>;
}

/** Responde como a Calendar API, sem rede. */
export function adaptadorSimulado(): AdaptadorGoogle {
  return {
    criar: async () => ({ id: `sim_${randomUUID().replaceAll("-", "").slice(0, 20)}`, etag: "1" }),
    atualizar: async () => ({ etag: String(Date.now()) }),
    apagar: async () => {},
  };
}

/** Agendas que a pessoa pode escolher (simulado: a do app ou a principal). */
export const CALENDARIOS_SIMULADOS = [
  { id: "consultorio", nome: "Consultório (criada pelo app)" },
  { id: "primary", nome: "Agenda principal" },
];

export interface EstadoIntegracao {
  conectada: boolean;
  simulada?: boolean;
  email?: string;
  calendarioId?: string;
  calendarioNome?: string;
  tituloSessao?: TituloSessao;
  ultimoSyncEm?: string | null;
  erro?: string | null;
  pendentes?: number;
  sincronizados?: number;
}

async function integracao(db: Db, ctx: Contexto) {
  return (await db
    .select()
    .from(t.integracoesGoogle)
    .where(and(eq(t.integracoesGoogle.consultorioId, ctx.consultorioId), eq(t.integracoesGoogle.usuarioId, ctx.usuarioId))))[0];
}

export async function estadoIntegracao(db: Db, ctx: Contexto): Promise<EstadoIntegracao> {
  const i = await integracao(db, ctx);
  if (!i) return { conectada: false };
  const pendentes = (await db.select({ n: sql<number>`count(distinct (${t.filaSaida.origem}, ${t.filaSaida.origemId}))::int` }).from(t.filaSaida).where(isNull(t.filaSaida.processadoEm)))[0]!.n;
  const sincronizados = (await db.select({ n: sql<number>`count(*)::int` }).from(t.eventosAgenda).where(eq(t.eventosAgenda.integracaoId, i.id)))[0]!.n;
  return {
    conectada: true,
    simulada: i.simulada,
    email: i.emailGoogle,
    calendarioId: i.calendarioId,
    calendarioNome: i.calendarioNome,
    tituloSessao: i.tituloSessao,
    ultimoSyncEm: i.ultimoSyncEm,
    erro: i.erro,
    pendentes,
    sincronizados,
  };
}

/** Põe na fila tudo o que deve estar no Google: sessões de 30 dias atrás em diante e compromissos. */
async function enfileirarTudo(db: Db, agora: Date) {
  const desde = new Date(agora.getTime() - 30 * 86_400_000).toISOString();
  await db.execute(sql`insert into ${t.filaSaida} (origem, origem_id) select 'sessao', id from ${t.sessoes} where inicio >= ${desde}`);
  await db.execute(sql`insert into ${t.filaSaida} (origem, origem_id) select 'compromisso', id from ${t.compromissos}`);
}

/** Conecta (simulado: sem OAuth; na 6.6, recebe o código do OAuth e guarda o token cifrado). */
export async function conectar(db: Db, ctx: Contexto, agora: Date, email = "conta.google@exemplo.com") {
  if (await integracao(db, ctx)) throw new ErroDominio(409, "O Google Agenda já está conectado.");
  const cal = CALENDARIOS_SIMULADOS[0]!;
  await db.transaction(async (tx) => {
    await tx.insert(t.integracoesGoogle)
      .values({ id: `ig_${randomUUID().slice(0, 8)}`, consultorioId: ctx.consultorioId, usuarioId: ctx.usuarioId, emailGoogle: email, calendarioId: cal.id, calendarioNome: cal.nome, simulada: true });
    await enfileirarTudo(tx as unknown as Db, agora);
  });
}

export async function configurar(db: Db, ctx: Contexto, e: { tituloSessao?: TituloSessao; calendarioId?: string }, agora: Date) {
  const i = await integracao(db, ctx);
  if (!i) throw new ErroDominio(409, "Conecte o Google Agenda primeiro.");
  const cal = e.calendarioId ? CALENDARIOS_SIMULADOS.find((c) => c.id === e.calendarioId) : undefined;
  if (e.calendarioId && !cal) throw new ErroDominio(400, "Agenda não encontrada.");
  await db.transaction(async (tx) => {
    await tx.update(t.integracoesGoogle)
      .set({ ...(e.tituloSessao ? { tituloSessao: e.tituloSessao } : {}), ...(cal ? { calendarioId: cal.id, calendarioNome: cal.nome } : {}) })
      .where(eq(t.integracoesGoogle.id, i.id));
    // Título ou agenda mudaram: tudo é reenviado. Trocar de agenda recria os eventos.
    if (cal && cal.id !== i.calendarioId) await tx.delete(t.eventosAgenda).where(eq(t.eventosAgenda.integracaoId, i.id));
    await enfileirarTudo(tx as unknown as Db, agora);
  });
}

/** Roda `fn` numa transação curta do consultório (ver `noConsultorio`). */
export type Executor = <T>(fn: (db: Db) => Promise<T>) => Promise<T>;

type Origem = "sessao" | "compromisso";
const chaveDe = (origem: Origem, id: string) => `${origem}:${id}`;

/** Uma sincronização por vez neste processo: duas juntas criariam eventos repetidos. */
let emAndamento: Promise<unknown> = Promise.resolve();
function umaPorVez<T>(fn: () => Promise<T>): Promise<T> {
  const r = emAndamento.then(fn);
  emAndamento = r.catch(() => {});
  return r;
}

/**
 * Esvazia a fila: para cada sessão/compromisso que mudou, cria, atualiza ou apaga o
 * evento. Itens repetidos contam uma vez. Falha num item não para os outros (ele fica
 * na fila, com a tentativa anotada).
 *
 * As chamadas ao Google ficam FORA das transações: uma resposta lenta não pode segurar o
 * banco, e um erro no meio não pode desfazer o registro de eventos que já foram criados.
 */
export function processarFila(executar: Executor, ctx: Contexto, adaptador: AdaptadorGoogle, agora: Date, limite = 500): Promise<{ enviados: number; falhas: number }> {
  return umaPorVez(async () => {
    const lote = await executar((db) => lerLote(db, ctx, limite));
    if (!lote) return { enviados: 0, falhas: 0 };
    const { i, itens } = lote;
    let enviados = 0;
    let falhas = 0;
    let ultimoErro: string | null = null;
    for (const { origem, origemId, ids, evento, googleEventoId } of itens) {
      const chave = and(eq(t.eventosAgenda.integracaoId, i.id), eq(t.eventosAgenda.origem, origem), eq(t.eventosAgenda.origemId, origemId));
      const sincronizadoEm = agora.toISOString();
      try {
        let gravar: (db: Db) => Promise<unknown> = async () => {};
        if (!evento) {
          if (googleEventoId) {
            await adaptador.apagar(i.calendarioId, googleEventoId);
            gravar = (db) => db.delete(t.eventosAgenda).where(chave).execute();
          }
        } else if (googleEventoId) {
          const r = await adaptador.atualizar(i.calendarioId, googleEventoId, evento);
          gravar = (db) => db.update(t.eventosAgenda).set({ etag: r.etag, sincronizadoEm }).where(chave).execute();
        } else {
          const r = await adaptador.criar(i.calendarioId, evento);
          gravar = (db) => db.insert(t.eventosAgenda).values({ integracaoId: i.id, origem, origemId, googleEventoId: r.id, etag: r.etag, sincronizadoEm }).execute();
        }
        await executar(async (db) => {
          await gravar(db);
          await db.update(t.filaSaida).set({ processadoEm: sincronizadoEm }).where(inArray(t.filaSaida.id, ids));
        });
        enviados++;
      } catch (e) {
        falhas++;
        // Erro do banco traz os valores da consulta na mensagem: não vai para a tela.
        ultimoErro = e instanceof Error && !(e instanceof DrizzleQueryError) ? e.message : "Falha ao falar com o Google";
        const erro = ultimoErro;
        await executar((db) =>
          db
            .update(t.filaSaida)
            .set({ tentativas: sql`${t.filaSaida.tentativas} + 1`, erro })
            .where(inArray(t.filaSaida.id, ids))
            .execute(),
        );
      }
    }
    await executar(async (db) => {
      await db.update(t.integracoesGoogle).set({ ultimoSyncEm: agora.toISOString(), erro: ultimoErro }).where(eq(t.integracoesGoogle.id, i.id));
      // Itens já enviados há mais de 7 dias saem da fila.
      await db.delete(t.filaSaida).where(lt(t.filaSaida.processadoEm, new Date(agora.getTime() - 7 * 86_400_000).toISOString()));
    });
    return { enviados, falhas };
  });
}

/** O que mudou, com o evento que deve ficar no Google (null = nenhum) e o que já está lá. */
async function lerLote(db: Db, ctx: Contexto, limite: number) {
  const i = await integracao(db, ctx);
  if (!i) return null;
  const pendentes = await db.select().from(t.filaSaida).where(isNull(t.filaSaida.processadoEm)).orderBy(asc(t.filaSaida.id)).limit(limite);
  const unicos = new Map<string, { origem: Origem; origemId: string; ids: number[] }>();
  for (const p of pendentes) {
    const k = chaveDe(p.origem, p.origemId);
    const u = unicos.get(k) ?? { origem: p.origem, origemId: p.origemId, ids: [] };
    u.ids.push(p.id);
    unicos.set(k, u);
  }
  if (!unicos.size) return { i, itens: [] };
  const apelidos = new Map((await db.select({ id: t.pacientes.id, apelido: t.pacientes.apelido }).from(t.pacientes)).map((p) => [p.id, { apelido: p.apelido }]));
  const sessoes = new Map((await listarSessoes(db)).map((s) => [s.id, s]));
  const compromissos = new Map((await listarCompromissos(db)).map((c) => [c.id, c]));
  const ligados = new Map(
    (await db.select().from(t.eventosAgenda).where(eq(t.eventosAgenda.integracaoId, i.id))).map((e) => [chaveDe(e.origem, e.origemId), e.googleEventoId]),
  );
  const itens = [...unicos.values()].map((u) => {
    let evento: EventoGoogle | null = null;
    if (u.origem === "sessao") {
      const s = sessoes.get(u.origemId);
      evento = s ? eventoDaSessao(s, apelidos.get(s.pacienteId), { titulo: i.tituloSessao, fuso: FUSO_CONSULTORIO }) : null;
    } else {
      const c = compromissos.get(u.origemId);
      evento = c ? eventoDoCompromisso(c) : null;
    }
    return { ...u, evento, googleEventoId: ligados.get(chaveDe(u.origem, u.origemId)) };
  });
  return { i, itens };
}

/** Desconecta; se pedido, apaga do Google os eventos criados pelo app. */
export function desconectar(executar: Executor, ctx: Contexto, adaptador: AdaptadorGoogle, apagarEventos: boolean): Promise<{ apagados: number }> {
  return umaPorVez(async () => {
    const { i, eventos } = await executar(async (db) => {
      const i = await integracao(db, ctx);
      return { i, eventos: i && apagarEventos ? await db.select().from(t.eventosAgenda).where(eq(t.eventosAgenda.integracaoId, i.id)) : [] };
    });
    if (!i) return { apagados: 0 };
    for (const e of eventos) await adaptador.apagar(i.calendarioId, e.googleEventoId);
    await executar(async (db) => {
      await db.delete(t.integracoesGoogle).where(eq(t.integracoesGoogle.id, i.id));
      await db.delete(t.filaSaida);
    });
    return { apagados: eventos.length };
  });
}
