/**
 * Regras do consultório sobre o banco (PostgreSQL). Quando mexe em mais de uma tabela, é
 * dentro de transação. Nenhuma consulta filtra por consultório: quem isola é o RLS, então
 * o `db` recebido tem de vir de `noConsultorio()`.
 *
 * SIGILO: nada aqui loga dados de pacientes.
 */
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lt, notInArray, sql } from "drizzle-orm";
import {
  FUSO_CONSULTORIO,
  MENSAGENS_PADRAO,
  HORARIO_ATENDIMENTO_PADRAO,
  horarioAtendimentoSchema,
  type HorarioAtendimento,
  MOEDAS,
  chaveDiaNoFuso,
  dataNoMes,
  dinheiro,
  fixosPendentes,
  sessaoCobravel,
  type Conta,
  type ContratoEntrada,
  type Contrato,
  type FeriadoEntrada,
  type Lancamento,
  type LancamentoEntrada,
  type Mensagens,
  type ReciboEntrada,
  type Moeda,
  type Nota,
  type NotaEntrada,
  type Pagina,
  type Acesso,
  type CodigoAcesso,
  type Configuracoes,
  type ResultadoBusca,
  type PacienteEntrada,
  type Paciente,
  type PacoteConsultorio,
  type Pagamento,
  type PagamentoEntrada,
  type Sessao,
  type SessaoAvulsa,
  type SessoesAvulsas,
  type SessaoPatch,
  type SessaoSeguintes,
  type Contexto,
  type SessaoUsuario,
  type Cotacao,
  lerPtax,
  type Compromisso,
  type CompromissoAlteracao,
  type CompromissoEntrada,
  type CompromissoExclusao,
  type CompromissoVinculo,
  datasDaRegra,
  diaIso,
  escreverRegra,
  lerRegra,
  partesNoFuso,
  instanteDeParede,
  regraAte,
  regraMovida,
} from "@consultorio/shared";
import type { Db } from "./db/conexao";
import * as t from "./db/schema";
import { diaDaSemanaIso, gerarVagas, moverVagaDaGrade, somarDias } from "./dominio/grade";

export class ErroDominio extends Error {
  constructor(
    public status: 400 | 401 | 403 | 404 | 409 | 429 | 503,
    mensagem: string,
    /** Nas recusas de acesso: o que a tela deve fazer. */
    public codigo?: CodigoAcesso,
  ) {
    super(mensagem);
  }
}

/** Quantas semanas à frente a grade fica gerada. */
export const SEMANAS_GERADAS = 8;

export const novoId = (prefixo: string) => `${prefixo}_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
export const hojeCivil = (agora: Date) => chaveDiaNoFuso(agora.getTime(), FUSO_CONSULTORIO);

function existe<T>(v: T | undefined, msg: string): T {
  if (v === undefined) throw new ErroDominio(404, msg);
  return v;
}

// ── Leitura ──────────────────────────────────────────────────

function paraPaciente(r: typeof t.pacientes.$inferSelect): Paciente {
  return {
    id: r.id,
    nome: r.nome,
    apelido: r.apelido,
    ...(r.contato ? { contato: r.contato } : {}),
    origem: r.origem,
    modalidade: r.modalidade,
    status: r.status,
    inicioEm: r.inicioEm,
    fuso: r.fuso,
    pontosFixos: r.pontosFixos,
    arquivadoEm: r.arquivadoEm,
  };
}

function paraContrato(r: typeof t.contratos.$inferSelect): Contrato {
  return {
    id: r.id,
    pacienteId: r.pacienteId,
    frequencia: r.diasSemana.length,
    diasSemana: r.diasSemana,
    horario: r.horario,
    ...(r.horariosDia ? { horariosDia: r.horariosDia } : {}),
    duracaoMin: r.duracaoMin,
    valor: dinheiro(r.valorCentavos, r.moeda),
    cobranca: r.cobranca,
    politicaFaltas: r.politicaFaltas,
    vigenteDe: r.vigenteDe,
    vigenteAte: r.vigenteAte,
  };
}

// ── Leitura por recurso (cada tela/app pede só o que precisa) ─

// Sessões, pagamentos e notas crescem sem parar: a API as entrega em páginas. O cursor é a
// posição do último item (campos da ordenação + id), então inserir ou apagar no meio não
// pula nem repete os outros. Sem `limite` vem tudo (uso interno).

export interface FiltroPagina {
  pacienteId?: string;
  cursor?: string;
  limite?: number;
}

function lerCursor(cursor: string, partes: number): string[] {
  try {
    const v: unknown = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
    // O primeiro campo é sempre data ou instante; os do meio também. O último é o id.
    if (Array.isArray(v) && v.length === partes && v.every((x) => typeof x === "string") && v.slice(0, -1).every((x) => !Number.isNaN(Date.parse(x)))) return v as string[];
  } catch {
    // cai no erro abaixo
  }
  throw new ErroDominio(400, "Cursor inválido.");
}

/** `linhas` veio com um item a mais que o limite: se ele existe, há próxima página. */
function cortar<L>(linhas: L[], limite: number | undefined, chave: (l: L) => string[]): { linhas: L[]; proximo: string | null } {
  if (!limite || linhas.length <= limite) return { linhas, proximo: null };
  const pagina = linhas.slice(0, limite);
  return { linhas: pagina, proximo: Buffer.from(JSON.stringify(chave(pagina[limite - 1]!)), "utf8").toString("base64url") };
}

export async function paginaSessoes(db: Db, f: FiltroPagina & { de?: string; ate?: string } = {}): Promise<Pagina<Sessao>> {
  const conds = [
    ...(f.pacienteId ? [eq(t.sessoes.pacienteId, f.pacienteId)] : []),
    ...(f.de ? [gte(t.sessoes.inicio, f.de)] : []),
    ...(f.ate ? [lt(t.sessoes.inicio, f.ate)] : []),
  ];
  if (f.cursor) {
    const [inicio, id] = lerCursor(f.cursor, 2);
    conds.push(sql`(${t.sessoes.inicio}, ${t.sessoes.id}) > (${inicio}::timestamptz, ${id})`);
  }
  const consulta = db.select().from(t.sessoes).where(and(...conds)).orderBy(asc(t.sessoes.inicio), asc(t.sessoes.id)).$dynamic();
  const { linhas, proximo } = cortar(await (f.limite ? consulta.limit(f.limite + 1) : consulta), f.limite, (s) => [s.inicio, s.id]);
  const daPagina = f.limite ? inArray(t.pagamentoSessoes.sessaoId, linhas.map((s) => s.id)) : undefined;
  const pagos = new Set((await db.select({ id: t.pagamentoSessoes.sessaoId }).from(t.pagamentoSessoes).where(daPagina)).map((v) => v.id));
  const itens = linhas.map((s) => ({
    id: s.id,
    pacienteId: s.pacienteId,
    contratoId: s.contratoId,
    inicio: s.inicio,
    duracaoMin: s.duracaoMin,
    estado: s.estado,
    valor: dinheiro(s.valorCentavos, s.moeda),
    pago: pagos.has(s.id),
  }));
  return { itens, proximo };
}

export async function paginaPagamentos(db: Db, f: FiltroPagina = {}): Promise<Pagina<Pagamento>> {
  const conds = f.pacienteId ? [eq(t.pagamentos.pacienteId, f.pacienteId)] : [];
  if (f.cursor) {
    const [data, criadoEm, id] = lerCursor(f.cursor, 3);
    conds.push(sql`(${t.pagamentos.data}, ${t.pagamentos.criadoEm}, ${t.pagamentos.id}) > (${data}::date, ${criadoEm}::timestamptz, ${id})`);
  }
  const consulta = db.select().from(t.pagamentos).where(and(...conds)).orderBy(asc(t.pagamentos.data), asc(t.pagamentos.criadoEm), asc(t.pagamentos.id)).$dynamic();
  const { linhas, proximo } = cortar(await (f.limite ? consulta.limit(f.limite + 1) : consulta), f.limite, (p) => [p.data, p.criadoEm, p.id]);
  const daPagina = f.limite ? inArray(t.pagamentoSessoes.pagamentoId, linhas.map((p) => p.id)) : undefined;
  const sessoesPorPagamento = new Map<string, string[]>();
  for (const v of await db.select().from(t.pagamentoSessoes).where(daPagina)) {
    sessoesPorPagamento.set(v.pagamentoId, [...(sessoesPorPagamento.get(v.pagamentoId) ?? []), v.sessaoId]);
  }
  const itens = linhas.map((p) => ({
    id: p.id,
    pacienteId: p.pacienteId,
    sessaoIds: sessoesPorPagamento.get(p.id) ?? [],
    valor: dinheiro(p.valorCentavos, p.moeda),
    data: p.data,
    meio: p.meio,
    contaId: p.contaId,
    reciboEm: p.reciboEm,
    ...(p.reciboNumero ? { reciboNumero: p.reciboNumero } : {}),
  }));
  return { itens, proximo };
}

export async function paginaNotas(db: Db, f: FiltroPagina = {}): Promise<Pagina<Nota>> {
  const conds = f.pacienteId ? [eq(t.notas.pacienteId, f.pacienteId)] : [];
  if (f.cursor) {
    const [criadoEm, id] = lerCursor(f.cursor, 2);
    conds.push(sql`(${t.notas.criadoEm}, ${t.notas.id}) > (${criadoEm}::timestamptz, ${id})`);
  }
  const consulta = db.select().from(t.notas).where(and(...conds)).orderBy(asc(t.notas.criadoEm), asc(t.notas.id)).$dynamic();
  const { linhas, proximo } = cortar(await (f.limite ? consulta.limit(f.limite + 1) : consulta), f.limite, (n) => [n.criadoEm, n.id]);
  const itens = linhas.map(({ supervisaoTexto, consultorioId: _c, ...n }) => ({ ...n, ...(supervisaoTexto ? { supervisaoTexto } : {}) }));
  return { itens, proximo };
}

export const listarSessoes = async (db: Db) => (await paginaSessoes(db)).itens;
export const listarPagamentos = async (db: Db) => (await paginaPagamentos(db)).itens;
export const listarNotas = async (db: Db) => (await paginaNotas(db)).itens;

export async function listarPacientes(db: Db): Promise<Paciente[]> {
  return (await db.select().from(t.pacientes).orderBy(asc(t.pacientes.nome))).map(paraPaciente);
}

export async function listarContratos(db: Db): Promise<Contrato[]> {
  return (await db.select().from(t.contratos).orderBy(asc(t.contratos.vigenteDe), asc(t.contratos.id))).map(paraContrato);
}

export async function listarContas(db: Db): Promise<Conta[]> {
  const linhas = await db.select().from(t.contas).orderBy(asc(t.contas.ordem));
  return linhas.map(({ ordem: _o, consultorioId: _c, ...c }) => c);
}

export async function listarFeriados(db: Db) {
  return await db.select({ data: t.feriados.data, descricao: t.feriados.descricao }).from(t.feriados).orderBy(asc(t.feriados.data));
}

/** Configurações do consultório + o relógio do servidor (as telas calculam "hoje" por ele). */
export async function lerConfiguracoes(db: Db, agora: Date, consultorioId = CONSULTORIO_LOCAL): Promise<Configuracoes> {
  return {
    agora: agora.toISOString(),
    moedas: await moedasAtivas(db, consultorioId),
    mensagens: await lerMensagens(db, consultorioId),
    horarioAtendimento: await lerHorarioAtendimento(db, consultorioId),
  };
}

/** Tudo de uma vez (testes e compatibilidade). As telas usam as leituras por recurso. */
export async function carregarConsultorio(db: Db, agora: Date, consultorioId = CONSULTORIO_LOCAL): Promise<PacoteConsultorio> {
  return {
    ...await lerConfiguracoes(db, agora, consultorioId),
    pacientes: await listarPacientes(db),
    contratos: await listarContratos(db),
    sessoes: await listarSessoes(db),
    pagamentos: await listarPagamentos(db),
    contas: await listarContas(db),
    feriados: await listarFeriados(db),
    notas: await listarNotas(db),
    lancamentos: await listarLancamentos(db),
    compromissos: await listarCompromissos(db),
    cotacoes: await listarCotacoes(db),
  };
}

// ── Autoria e registro de acesso ─────────────────────────────

const criacao = (por: string) => ({ criadoPor: por, atualizadoPor: por, atualizadoEm: new Date().toISOString() });
const alteracao = (por: string) => ({ atualizadoPor: por, atualizadoEm: new Date().toISOString() });

export type AcaoAcesso = Acesso["acao"];

/** Registra quem abriu o quê (só ids e a ação; nunca conteúdo nem termo buscado). */
export async function registrarAcesso(db: Db, ctx: Contexto, acao: AcaoAcesso, pacienteId: string | null, agora: Date) {
  await db.insert(t.acessos).values({ consultorioId: ctx.consultorioId, usuarioId: ctx.usuarioId, acao, pacienteId, em: agora.toISOString() });
}

/** Últimos acessos do consultório, mais recentes primeiro. */
export async function listarAcessos(db: Db, consultorioId: string, limite = 200): Promise<Acesso[]> {
  return await db
    .select({ em: t.acessos.em, acao: t.acessos.acao, pacienteId: t.acessos.pacienteId, usuario: sql<string>`coalesce(${t.usuarios.nome}, 'Pessoa removida')` })
    .from(t.acessos)
    // Quem saiu do consultório deixa de aparecer em usuarios (RLS), mas o registro continua.
    .leftJoin(t.usuarios, eq(t.usuarios.id, t.acessos.usuarioId))
    .where(eq(t.acessos.consultorioId, consultorioId))
    .orderBy(desc(t.acessos.em), desc(t.acessos.id))
    .limit(limite);
}

// ── Consultório, usuário e contexto ──────────────────────────

/** Consultório e usuário da versão local (criados pela migração 0001). */
export const CONSULTORIO_LOCAL = "cons_local";
export const USUARIO_LOCAL = "u_local";

/**
 * Contexto da versão local: o usuário fixo, no seu consultório, com o papel que ele
 * tem lá. Com login, quem define o contexto é `acesso.ts`, pelo token.
 */
export async function contextoLocal(db: Db): Promise<Contexto> {
  const m = (await db.select().from(t.membros).where(eq(t.membros.usuarioId, USUARIO_LOCAL)))[0];
  if (!m) throw new ErroDominio(409, "Banco sem o usuário local. Rode as migrações.");
  return { usuarioId: m.usuarioId, consultorioId: m.consultorioId, papel: m.papel };
}

/** Quem está usando, em qual consultório e com que papel (para a tela). */
export async function sessaoDoUsuario(db: Db, ctx: Contexto): Promise<SessaoUsuario> {
  const u = existe((await db.select().from(t.usuarios).where(eq(t.usuarios.id, ctx.usuarioId)))[0], "Usuário não encontrado");
  const c = existe((await db.select().from(t.consultorios).where(eq(t.consultorios.id, ctx.consultorioId)))[0], "Consultório não encontrado");
  return { usuario: { id: u.id, nome: u.nome, email: u.email }, consultorio: { id: c.id, nome: c.nome }, papel: ctx.papel };
}

type LinhaConfig = typeof t.configuracoes.$inferSelect;

async function lerConfig(db: Db, consultorioId: string): Promise<LinhaConfig> {
  return (
    (await db.select().from(t.configuracoes).where(eq(t.configuracoes.consultorioId, consultorioId)))[0] ?? {
      consultorioId,
      moedas: [],
      mensagens: null,
      horarioAtendimento: null,
      atualizadoEm: "",
    }
  );
}

async function gravarConfig(db: Db, consultorioId: string, mudanca: Partial<Omit<LinhaConfig, "consultorioId" | "atualizadoEm">>) {
  const set = { ...mudanca, atualizadoEm: new Date().toISOString() };
  await db.insert(t.configuracoes)
    .values({ consultorioId, ...set })
    .onConflictDoUpdate({ target: t.configuracoes.consultorioId, set });
}

// ── Mensagens e modelos (Configurações) ──────────────────────

export async function lerMensagens(db: Db, consultorioId = CONSULTORIO_LOCAL): Promise<Mensagens> {
  return { ...MENSAGENS_PADRAO, ...(((await lerConfig(db, consultorioId)).mensagens ?? {}) as Partial<Mensagens>) };
}

export async function definirMensagens(db: Db, m: Mensagens, consultorioId = CONSULTORIO_LOCAL) {
  await gravarConfig(db, consultorioId, { mensagens: m });
}

// ── Horário de atendimento ───────────────────────────────────

export async function lerHorarioAtendimento(db: Db, consultorioId = CONSULTORIO_LOCAL): Promise<HorarioAtendimento> {
  const v = (await lerConfig(db, consultorioId)).horarioAtendimento;
  const r = v ? horarioAtendimentoSchema.safeParse(v) : null;
  return r?.success ? r.data : HORARIO_ATENDIMENTO_PADRAO;
}

export async function definirHorarioAtendimento(db: Db, h: HorarioAtendimento, consultorioId = CONSULTORIO_LOCAL) {
  await gravarConfig(db, consultorioId, { horarioAtendimento: h });
}

// ── Moedas ───────────────────────────────────────────────────

export async function moedasAtivas(db: Db, consultorioId = CONSULTORIO_LOCAL): Promise<Moeda[]> {
  const lista = (await lerConfig(db, consultorioId)).moedas;
  return MOEDAS.filter((m) => m === "BRL" || lista.includes(m));
}

export async function definirMoedas(db: Db, moedas: Moeda[], consultorioId = CONSULTORIO_LOCAL) {
  const novas = MOEDAS.filter((m) => m === "BRL" || moedas.includes(m));
  const desligadas = MOEDAS.filter((m) => !novas.includes(m));
  if (desligadas.length) {
    const emUso = (await db
      .select({ moeda: t.contratos.moeda })
      .from(t.contratos)
      .where(and(inArray(t.contratos.moeda, desligadas), isNull(t.contratos.vigenteAte))))[0];
    if (emUso) throw new ErroDominio(409, `Há contrato vigente em ${emUso.moeda}. Altere o contrato antes de desligar a moeda.`);
  }
  await gravarConfig(db, consultorioId, { moedas: novas });
}

// ── Grade → sessões ─────────────────────────────────────────

/** Gera (sem duplicar) as sessões das próximas semanas para pacientes ativos. */
export async function garantirSessoes(db: Db, agora: Date): Promise<number> {
  const hoje = hojeCivil(agora);
  const ate = somarDias(hoje, SEMANAS_GERADAS * 7);
  const ativos = (await db
    .select({ id: t.pacientes.id })
    .from(t.pacientes)
    .where(and(eq(t.pacientes.status, "ativo"), isNull(t.pacientes.arquivadoEm))))
    .map((p) => p.id);
  if (ativos.length === 0) return 0;
  const feriados = new Set((await db.select({ data: t.feriados.data }).from(t.feriados)).map((f) => f.data));
  const contratos = await db.select().from(t.contratos).where(inArray(t.contratos.pacienteId, ativos));
  const novas: (typeof t.sessoes.$inferInsert)[] = [];
  for (const k of contratos) {
    if (k.vigenteAte && k.vigenteAte < hoje) continue;
    const vagas = gerarVagas(
      { ...k, valor: dinheiro(k.valorCentavos, k.moeda) },
      { de: hoje, ate, feriados, fuso: FUSO_CONSULTORIO },
    );
    for (const v of vagas) {
      novas.push({
        id: novoId("s"),
        pacienteId: v.pacienteId,
        contratoId: v.contratoId,
        vaga: v.vaga,
        inicio: v.inicio,
        duracaoMin: v.duracaoMin,
        estado: "agendada",
        valorCentavos: v.valor.centavos,
        moeda: v.valor.moeda,
      });
    }
  }
  // Em lotes: o Postgres aceita até 65.535 parâmetros por comando.
  let criadas = 0;
  for (let i = 0; i < novas.length; i += 1000) {
    criadas += (await db.insert(t.sessoes).values(novas.slice(i, i + 1000)).onConflictDoNothing().returning({ id: t.sessoes.id })).length;
  }
  return criadas;
}

/**
 * Sessões geradas pela grade, ainda agendadas, sem pagamento e sem nota, que podem
 * ser descartadas (e refeitas) quando a grade muda.
 */
function descartaveis() {
  return and(
    eq(t.sessoes.estado, "agendada"),
    isNotNull(t.sessoes.contratoId),
    notInArray(t.sessoes.id, sql`(select ${t.pagamentoSessoes.sessaoId} from ${t.pagamentoSessoes})`),
    notInArray(t.sessoes.id, sql`(select ${t.notas.sessaoId} from ${t.notas} where ${t.notas.sessaoId} is not null)`),
  );
}

async function removerFuturas(db: Db, pacienteId: string, agora: Date) {
  await db.delete(t.sessoes)
    .where(and(eq(t.sessoes.pacienteId, pacienteId), gt(t.sessoes.inicio, agora.toISOString()), descartaveis()));
}

// ── Sessões ──────────────────────────────────────────────────

async function contaPadrao(db: Db, moeda: Moeda): Promise<string> {
  const contas = await db
    .select()
    .from(t.contas)
    .where(and(eq(t.contas.moeda, moeda), eq(t.contas.ativa, true)))
    .orderBy(asc(t.contas.ordem));
  const conta = contas.find((c) => c.tipo === "corrente") ?? contas[0];
  if (!conta) throw new ErroDominio(409, `Cadastre uma conta em ${moeda} (Configurações) para registrar pagamentos nessa moeda.`);
  return conta.id;
}

async function desvincularPagamento(db: Db, sessaoId: string) {
  const v = (await db.select().from(t.pagamentoSessoes).where(eq(t.pagamentoSessoes.sessaoId, sessaoId)))[0];
  if (!v) return;
  await db.delete(t.pagamentoSessoes).where(eq(t.pagamentoSessoes.sessaoId, sessaoId));
  // Pagamento que não quita mais nenhuma sessão some junto (era o "Pago" rápido).
  const restantes = await db.select().from(t.pagamentoSessoes).where(eq(t.pagamentoSessoes.pagamentoId, v.pagamentoId));
  if (restantes.length === 0) await db.delete(t.pagamentos).where(eq(t.pagamentos.id, v.pagamentoId));
}

export async function atualizarSessao(db: Db, id: string, patch: SessaoPatch, agora: Date, por: string = USUARIO_LOCAL) {
  await db.transaction(async (tx) => {
    const s = existe((await tx.select().from(t.sessoes).where(eq(t.sessoes.id, id)))[0], "Sessão não encontrada");
    const estado = patch.estado ?? s.estado;
    const mudancas: Partial<typeof t.sessoes.$inferInsert> = { ...alteracao(por) };
    if (patch.estado) mudancas.estado = patch.estado;
    if (patch.inicio) mudancas.inicio = new Date(patch.inicio).toISOString();
    if (patch.duracaoMin) mudancas.duracaoMin = patch.duracaoMin;
    await tx.update(t.sessoes).set(mudancas).where(eq(t.sessoes.id, id));

    const vinculada = !!(await tx.select().from(t.pagamentoSessoes).where(eq(t.pagamentoSessoes.sessaoId, id)))[0];
    const deveEstarPaga = sessaoCobravel(estado) && (patch.pago ?? vinculada);
    if (patch.pago && !sessaoCobravel(estado)) {
      throw new ErroDominio(409, "Só sessões realizadas ou faltas cobradas podem ser marcadas como pagas.");
    }
    if (vinculada && !deveEstarPaga) await desvincularPagamento(tx as unknown as Db, id);
    if (!vinculada && deveEstarPaga) {
      const pagamentoId = novoId("pg");
      await tx.insert(t.pagamentos)
        .values({
          id: pagamentoId,
          pacienteId: s.pacienteId,
          valorCentavos: s.valorCentavos,
          moeda: s.moeda,
          data: hojeCivil(agora),
          meio: s.moeda === "BRL" ? "pix" : "transferencia",
          contaId: await contaPadrao(tx as unknown as Db, s.moeda),
          ...criacao(por),
        });
      await tx.insert(t.pagamentoSessoes).values({ pagamentoId, sessaoId: id });
    }
  });
}

export async function criarSessaoAvulsa(db: Db, e: SessaoAvulsa, por: string = USUARIO_LOCAL): Promise<string> {
  existe((await db.select().from(t.pacientes).where(eq(t.pacientes.id, e.pacienteId)))[0], "Paciente não encontrado");
  const id = novoId("s");
  await db.insert(t.sessoes)
    .values({
      id,
      pacienteId: e.pacienteId,
      inicio: new Date(e.inicio).toISOString(),
      duracaoMin: e.duracaoMin,
      estado: "agendada",
      valorCentavos: e.valor.centavos,
      moeda: e.valor.moeda,
      ...criacao(por),
    });
  return id;
}

/** Várias sessões avulsas do mesmo paciente. Horários repetidos no pedido contam uma vez. */
export async function criarSessoesAvulsas(db: Db, e: SessoesAvulsas, por: string = USUARIO_LOCAL): Promise<string[]> {
  const { inicios, ...comum } = e;
  const unicos = [...new Set(inicios.map((i) => new Date(i).toISOString()))].sort();
  return await db.transaction(async (tx) => {
    const ids: string[] = [];
    for (const inicio of unicos) ids.push(await criarSessaoAvulsa(tx as unknown as Db, { ...comum, inicio }, por));
    return ids;
  });
}

/** Exclui sessões avulsas criadas por engano. As que têm nota ou pagamento são histórico e não saem. */
export async function excluirSessoesAvulsas(db: Db, ids: string[]) {
  await db.transaction(async (tx) => {
    const apagadas = await tx.delete(t.sessoes)
      .where(
        and(
          inArray(t.sessoes.id, ids),
          isNull(t.sessoes.contratoId),
          inArray(t.sessoes.estado, ["agendada", "cancelada", "remarcada"]),
          notInArray(t.sessoes.id, sql`(select ${t.pagamentoSessoes.sessaoId} from ${t.pagamentoSessoes})`),
          notInArray(t.sessoes.id, sql`(select ${t.notas.sessaoId} from ${t.notas} where ${t.notas.sessaoId} is not null)`),
        ),
      )
      .returning({ id: t.sessoes.id });
    if (apagadas.length !== new Set(ids).size) {
      throw new ErroDominio(409, "Só dá para excluir sessões avulsas sem registro, nota ou pagamento. As outras podem ser canceladas.");
    }
  });
}

// ── Pacientes ────────────────────────────────────────────────

export async function criarPaciente(db: Db, e: PacienteEntrada, por: string = USUARIO_LOCAL): Promise<string> {
  const id = novoId("p");
  await db.insert(t.pacientes)
    .values({ id, ...e, contato: e.contato || null, pontosFixos: e.pontosFixos ?? "", ...criacao(por) });
  return id;
}

export async function atualizarPaciente(db: Db, id: string, e: Partial<PacienteEntrada>, agora: Date, por: string = USUARIO_LOCAL) {
  await db.transaction(async (tx) => {
    const atual = existe((await tx.select().from(t.pacientes).where(eq(t.pacientes.id, id)))[0], "Paciente não encontrado");
    const dados = { ...e, ...(e.contato !== undefined ? { contato: e.contato || null } : {}), ...alteracao(por) };
    await tx.update(t.pacientes).set(dados).where(eq(t.pacientes.id, id));
    // Saiu de "ativo": as sessões futuras geradas pela grade deixam de existir.
    if (e.status && e.status !== "ativo" && atual.status === "ativo") await removerFuturas(tx as unknown as Db, id, agora);
  });
  await garantirSessoes(db, agora);
}

async function exigirInterrompido(db: Db, id: string) {
  const p = existe((await db.select().from(t.pacientes).where(eq(t.pacientes.id, id)))[0], "Paciente não encontrado");
  if (p.status !== "interrompido") {
    throw new ErroDominio(409, "Só pacientes com status “interrompido” podem ser arquivados ou excluídos.");
  }
  return p;
}

/** Padrão: arquiva (some das listas, prontuário fica guardado — CFP pede 5 anos). */
export async function arquivarPaciente(db: Db, id: string, agora: Date) {
  await exigirInterrompido(db, id);
  await db.transaction(async (tx) => {
    await tx.update(t.pacientes).set({ arquivadoEm: agora.toISOString() }).where(eq(t.pacientes.id, id));
    await removerFuturas(tx as unknown as Db, id, agora);
  });
}

export async function desarquivarPaciente(db: Db, id: string) {
  existe((await db.select().from(t.pacientes).where(eq(t.pacientes.id, id)))[0], "Paciente não encontrado");
  await db.update(t.pacientes).set({ arquivadoEm: null }).where(eq(t.pacientes.id, id));
}

/** Exclusão definitiva: apaga paciente, contratos, sessões, pagamentos (e notas). Sem volta. */
export async function excluirPaciente(db: Db, id: string) {
  await exigirInterrompido(db, id);
  await db.delete(t.pacientes).where(eq(t.pacientes.id, id));
}

// ── Contratos ────────────────────────────────────────────────

export async function salvarContrato(db: Db, pacienteId: string, e: ContratoEntrada, agora: Date): Promise<string> {
  const id = novoId("k");
  await db.transaction(async (tx) => {
    existe((await tx.select().from(t.pacientes).where(eq(t.pacientes.id, pacienteId)))[0], "Paciente não encontrado");
    const vigentes = await tx
      .select()
      .from(t.contratos)
      .where(and(eq(t.contratos.pacienteId, pacienteId), sql`(${t.contratos.vigenteAte} is null or ${t.contratos.vigenteAte} >= ${e.vigenteDe}::date)`));
    for (const atual of vigentes) {
      // Agendadas a partir da nova vigência saem; o passado fica intacto.
      await tx.delete(t.sessoes)
        .where(and(eq(t.sessoes.contratoId, atual.id), sql`substr(${t.sessoes.vaga}, 1, 10) >= ${e.vigenteDe}`, descartaveis()));
      if (atual.vigenteDe >= e.vigenteDe) {
        const usadas = (await tx.select({ n: sql<number>`count(*)::int` }).from(t.sessoes).where(eq(t.sessoes.contratoId, atual.id)))[0]!.n;
        if (usadas > 0) {
          throw new ErroDominio(409, `O contrato atual começou em ${atual.vigenteDe} e já tem sessões. A nova vigência precisa começar depois dessa data.`);
        }
        await tx.delete(t.contratos).where(eq(t.contratos.id, atual.id));
      } else {
        await tx.update(t.contratos).set({ vigenteAte: somarDias(e.vigenteDe, -1) }).where(eq(t.contratos.id, atual.id));
      }
    }
    await tx.insert(t.contratos)
      .values({
        id,
        pacienteId,
        diasSemana: [...new Set(e.diasSemana)].sort((a, b) => a - b),
        horario: e.horario,
        horariosDia: e.horariosDia && Object.keys(e.horariosDia).length ? e.horariosDia : null,
        duracaoMin: e.duracaoMin,
        valorCentavos: e.valor.centavos,
        moeda: e.valor.moeda,
        cobranca: e.cobranca,
        politicaFaltas: e.politicaFaltas ?? "",
        vigenteDe: e.vigenteDe,
      });
  });
  await garantirSessoes(db, agora);
  return id;
}

export async function encerrarContrato(db: Db, id: string, ate: string) {
  await db.transaction(async (tx) => {
    const k = existe((await tx.select().from(t.contratos).where(eq(t.contratos.id, id)))[0], "Contrato não encontrado");
    if (ate < k.vigenteDe) throw new ErroDominio(400, "O fim não pode ser antes do início do contrato.");
    await tx.update(t.contratos).set({ vigenteAte: ate }).where(eq(t.contratos.id, id));
    await tx.delete(t.sessoes)
      .where(and(eq(t.sessoes.contratoId, id), sql`substr(${t.sessoes.vaga}, 1, 10) > ${ate}`, descartaveis()));
  });
}

/**
 * "Esta e as seguintes": a sessão `id` (da grade) vai para `e.inicio` com `e.duracaoMin`,
 * e a grade passa a valer assim a partir dela. O contrato atual termina na véspera e
 * começa uma nova versão (ou, se esta é a primeira vaga, o contrato muda no lugar).
 * Sessões já realizadas, pagas, com nota ou remarcadas à mão não mudam: o retorno diz
 * quantas ficaram como estavam.
 */
export async function alterarDaquiEmDiante(db: Db, id: string, e: SessaoSeguintes, agora: Date): Promise<{ mantidas: number }> {
  let mantidas = 0;
  await db.transaction(async (tx) => {
    const s = existe((await tx.select().from(t.sessoes).where(eq(t.sessoes.id, id)))[0], "Sessão não encontrada");
    if (!s.contratoId || !s.vaga) throw new ErroDominio(400, "Sessão avulsa não faz parte de uma grade fixa.");
    const k = existe((await tx.select().from(t.contratos).where(eq(t.contratos.id, s.contratoId)))[0], "Contrato não encontrado");
    const dataVaga = s.vaga.slice(0, 10);
    const diaAntigo = Number(s.vaga.split("#")[1]);
    const novoInicio = new Date(e.inicio);
    const dataNova = chaveDiaNoFuso(novoInicio.getTime(), FUSO_CONSULTORIO);
    const horaNova = new Intl.DateTimeFormat("en-GB", { timeZone: FUSO_CONSULTORIO, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(novoInicio);
    const grade = moverVagaDaGrade({ diasSemana: k.diasSemana, horario: k.horario, horariosDia: k.horariosDia }, diaAntigo, diaDaSemanaIso(dataNova), horaNova);
    const vigenteDe = dataNova < dataVaga ? dataNova : dataVaga;
    if (k.vigenteAte && k.vigenteAte < vigenteDe) throw new ErroDominio(409, "O contrato desta sessão já terminou.");
    const depois = (await tx
      .select({ id: t.contratos.id })
      .from(t.contratos)
      .where(and(eq(t.contratos.pacienteId, k.pacienteId), gt(t.contratos.vigenteDe, k.vigenteDe))))[0];
    if (depois) throw new ErroDominio(409, "Já existe uma mudança de horário marcada para depois. Ajuste pela ficha do paciente.");

    // Sessões da grade a partir daqui: as que podem ser refeitas saem; as outras ficam.
    const daqui = and(eq(t.sessoes.contratoId, k.id), sql`substr(${t.sessoes.vaga}, 1, 10) >= ${vigenteDe}`);
    const total = (await tx.select({ n: sql<number>`count(*)::int` }).from(t.sessoes).where(daqui))[0]!.n;
    const removidas = (await tx.delete(t.sessoes).where(and(daqui, descartaveis())).returning({ id: t.sessoes.id })).length;
    mantidas = total - removidas;

    const valores = {
      diasSemana: grade.diasSemana,
      horario: grade.horario,
      horariosDia: grade.horariosDia,
      duracaoMin: e.duracaoMin,
    };
    let contratoId = k.id;
    if (k.vigenteDe >= vigenteDe) {
      await tx.update(t.contratos).set(valores).where(eq(t.contratos.id, k.id));
    } else {
      contratoId = novoId("k");
      await tx.update(t.contratos).set({ vigenteAte: somarDias(vigenteDe, -1) }).where(eq(t.contratos.id, k.id));
      await tx.insert(t.contratos)
        .values({
          ...valores,
          id: contratoId,
          pacienteId: k.pacienteId,
          valorCentavos: k.valorCentavos,
          moeda: k.moeda,
          cobranca: k.cobranca,
          politicaFaltas: k.politicaFaltas,
          vigenteDe,
          vigenteAte: k.vigenteAte,
        });
      // As que ficaram passam para a nova versão, para a grade não gerar a mesma vaga de novo.
      await tx.update(t.sessoes).set({ contratoId }).where(daqui);
    }

    // A própria sessão, se não pôde ser refeita (ex.: tem nota), muda de horário e de vaga.
    if ((await tx.select().from(t.sessoes).where(eq(t.sessoes.id, id)))[0]) {
      await tx.update(t.sessoes)
        .set({ inicio: novoInicio.toISOString(), duracaoMin: e.duracaoMin, contratoId, vaga: `${dataNova}#${diaDaSemanaIso(dataNova)}` })
        .where(eq(t.sessoes.id, id));
      mantidas -= 1;
    }
  });
  await garantirSessoes(db, agora);
  return { mantidas };
}

// ── Pagamentos ───────────────────────────────────────────────

export async function registrarPagamento(db: Db, e: PagamentoEntrada & { sessaoIds: string[] }, por: string = USUARIO_LOCAL): Promise<string> {
  const id = novoId("pg");
  await db.transaction(async (tx) => {
    existe((await tx.select().from(t.pacientes).where(eq(t.pacientes.id, e.pacienteId)))[0], "Paciente não encontrado");
    const conta = existe((await tx.select().from(t.contas).where(eq(t.contas.id, e.contaId)))[0], "Conta não encontrada");
    if (conta.moeda !== e.valor.moeda) throw new ErroDominio(400, `A conta escolhida é em ${conta.moeda}, mas o pagamento é em ${e.valor.moeda}.`);
    if (e.sessaoIds.length) {
      const ss = await tx.select().from(t.sessoes).where(inArray(t.sessoes.id, e.sessaoIds));
      const ja = await tx.select().from(t.pagamentoSessoes).where(inArray(t.pagamentoSessoes.sessaoId, e.sessaoIds));
      if (ss.length !== e.sessaoIds.length || ss.some((s) => s.pacienteId !== e.pacienteId)) throw new ErroDominio(400, "Sessões inválidas para este paciente.");
      if (ss.some((s) => s.moeda !== e.valor.moeda)) throw new ErroDominio(400, "As sessões escolhidas estão em outra moeda.");
      if (ss.some((s) => !sessaoCobravel(s.estado))) throw new ErroDominio(400, "Só sessões realizadas ou faltas cobradas podem ser quitadas.");
      if (ja.length) throw new ErroDominio(409, "Alguma das sessões escolhidas já está paga.");
    }
    await tx.insert(t.pagamentos)
      .values({
        id,
        pacienteId: e.pacienteId,
        valorCentavos: e.valor.centavos,
        moeda: e.valor.moeda,
        data: e.data,
        meio: e.meio,
        contaId: e.contaId,
        observacao: e.observacao ?? "",
        ...criacao(por),
      });
    for (const sessaoId of e.sessaoIds) await tx.insert(t.pagamentoSessoes).values({ pagamentoId: id, sessaoId });
  });
  return id;
}

export async function marcarRecibo(db: Db, id: string, e: ReciboEntrada, por: string = USUARIO_LOCAL) {
  const r = await db
    .update(t.pagamentos)
    .set({ reciboEm: e.em, reciboNumero: e.em ? (e.numero ?? "") : "", ...alteracao(por) })
    .where(eq(t.pagamentos.id, id))
    .returning({ id: t.pagamentos.id });
  if (!r.length) throw new ErroDominio(404, "Pagamento não encontrado");
}

export async function excluirPagamento(db: Db, id: string) {
  const r = await db.delete(t.pagamentos).where(eq(t.pagamentos.id, id)).returning({ id: t.pagamentos.id });
  if (!r.length) throw new ErroDominio(404, "Pagamento não encontrado");
}

// ── Feriados e contas ────────────────────────────────────────

export async function adicionarFeriado(db: Db, e: FeriadoEntrada) {
  await db.transaction(async (tx) => {
    await tx.insert(t.feriados).values(e).onConflictDoUpdate({ target: [t.feriados.consultorioId, t.feriados.data], set: { descricao: e.descricao } });
    await tx.delete(t.sessoes)
      .where(and(sql`substr(${t.sessoes.vaga}, 1, 10) = ${e.data}`, descartaveis()));
  });
}

export async function removerFeriado(db: Db, data: string, agora: Date) {
  await db.delete(t.feriados).where(eq(t.feriados.data, data));
  await garantirSessoes(db, agora);
}

export async function criarConta(db: Db, c: Omit<Conta, "id" | "ativa">): Promise<string> {
  const id = novoId("c");
  await db.insert(t.contas).values({ id, ...c, ativa: true });
  return id;
}


// ── Lançamentos (Finanças v0) ────────────────────────────────

export async function listarLancamentos(db: Db): Promise<Lancamento[]> {
  return (await db
    .select()
    .from(t.lancamentos)
    .orderBy(desc(t.lancamentos.data), asc(t.lancamentos.id)))
    .map((l) => ({
      id: l.id,
      data: l.data,
      valor: dinheiro(l.valorCentavos, l.moeda),
      tipo: l.tipo,
      descricao: l.descricao,
      categoria: l.categoria,
      fixo: l.fixo,
      serieId: l.serieId,
    }));
}

async function exigirMoedaAtiva(db: Db, moeda: Moeda) {
  if (!(await moedasAtivas(db)).includes(moeda)) throw new ErroDominio(400, `Ligue ${moeda} em Configurações para lançar nessa moeda.`);
}

export async function criarLancamento(db: Db, e: LancamentoEntrada): Promise<string> {
  await exigirMoedaAtiva(db, e.valor.moeda);
  const id = novoId("l");
  await db.insert(t.lancamentos)
    .values({
      id,
      data: e.data,
      tipo: e.tipo,
      descricao: e.descricao,
      valorCentavos: e.valor.centavos,
      moeda: e.valor.moeda,
      categoria: e.categoria,
      fixo: e.fixo ?? false,
      serieId: e.fixo ? id : null,
    });
  return id;
}

export async function atualizarLancamento(db: Db, id: string, e: Partial<LancamentoEntrada>) {
  const l = existe((await db.select().from(t.lancamentos).where(eq(t.lancamentos.id, id)))[0], "Lançamento não encontrado");
  if (e.valor) await exigirMoedaAtiva(db, e.valor.moeda);
  const mudancas: Partial<typeof t.lancamentos.$inferInsert> = {};
  if (e.data !== undefined) mudancas.data = e.data;
  if (e.tipo !== undefined) mudancas.tipo = e.tipo;
  if (e.descricao !== undefined) mudancas.descricao = e.descricao;
  if (e.categoria !== undefined) mudancas.categoria = e.categoria;
  if (e.valor) {
    mudancas.valorCentavos = e.valor.centavos;
    mudancas.moeda = e.valor.moeda;
  }
  if (e.fixo !== undefined) {
    mudancas.fixo = e.fixo;
    // Virou fixo agora: começa uma série a partir dele.
    if (e.fixo && !l.serieId) mudancas.serieId = l.id;
  }
  await db.update(t.lancamentos).set(mudancas).where(eq(t.lancamentos.id, id));
}

export async function excluirLancamento(db: Db, id: string) {
  const r = await db.delete(t.lancamentos).where(eq(t.lancamentos.id, id)).returning({ id: t.lancamentos.id });
  if (!r.length) throw new ErroDominio(404, "Lançamento não encontrado");
}

/** Repete no mês ("yyyy-MM") o último lançamento de cada fixo ainda não lançado. */
export async function lancarFixos(db: Db, mes: string): Promise<number> {
  return await db.transaction(async (tx) => {
    const pendentes = fixosPendentes(await listarLancamentos(tx as unknown as Db), mes);
    for (const m of pendentes) {
      await tx.insert(t.lancamentos)
        .values({
          id: novoId("l"),
          data: dataNoMes(m.data, mes),
          tipo: m.tipo,
          descricao: m.descricao,
          valorCentavos: m.valor.centavos,
          moeda: m.valor.moeda,
          categoria: m.categoria,
          fixo: true,
          serieId: m.serieId,
        });
    }
    return pendentes.length;
  });
}

// ── Notas e busca ────────────────────────────────────────────

export async function criarNota(db: Db, e: NotaEntrada, por: string = USUARIO_LOCAL): Promise<string> {
  existe((await db.select().from(t.pacientes).where(eq(t.pacientes.id, e.pacienteId)))[0], "Paciente não encontrado");
  if (e.sessaoId) {
    const s = existe((await db.select().from(t.sessoes).where(eq(t.sessoes.id, e.sessaoId)))[0], "Sessão não encontrada");
    if (s.pacienteId !== e.pacienteId) throw new ErroDominio(400, "A sessão é de outro paciente.");
  }
  const id = novoId("n");
  await db.insert(t.notas)
    .values({
      id,
      pacienteId: e.pacienteId,
      sessaoId: e.sessaoId ?? null,
      tipo: e.sessaoId ? "sessao" : "fixa",
      texto: e.texto,
      tags: e.tags ?? [],
      levarSupervisao: e.levarSupervisao ?? false,
      natureza: e.natureza ?? "documental",
      supervisaoTexto: e.supervisaoTexto ?? "",
      supervisaoEm: e.supervisaoEm ?? null,
      criadoPor: por,
    });
  return id;
}

/** `atualizadoEm` atual de uma nota (a "versão" usada para detectar conflito). */
export async function versaoDaNota(db: Db, id: string): Promise<string> {
  return existe((await db.select({ v: t.notas.atualizadoEm }).from(t.notas).where(eq(t.notas.id, id)))[0], "Nota não encontrada").v;
}

/**
 * Atualiza uma nota. Se `versao` vier (o `atualizadoEm` que a tela leu) e a nota tiver
 * mudado desde então (outra aba, outro aparelho), recusa com 409 em vez de sobrescrever.
 * Devolve o novo `atualizadoEm`.
 */
export async function atualizarNota(db: Db, id: string, e: Partial<Omit<NotaEntrada, "pacienteId">> & { versao?: string }, por: string = USUARIO_LOCAL): Promise<string> {
  const n = existe((await db.select().from(t.notas).where(eq(t.notas.id, id)))[0], "Nota não encontrada");
  if (e.versao && e.versao !== n.atualizadoEm) {
    throw new ErroDominio(409, "Esta nota foi alterada em outro lugar depois que você abriu. Copie o seu texto e reabra a nota.");
  }
  const atualizadoEm = new Date().toISOString();
  const mudancas: Partial<typeof t.notas.$inferInsert> = { atualizadoEm, atualizadoPor: por };
  if (e.texto !== undefined) mudancas.texto = e.texto;
  if (e.tags !== undefined) mudancas.tags = e.tags;
  if (e.levarSupervisao !== undefined) mudancas.levarSupervisao = e.levarSupervisao;
  if (e.natureza !== undefined) mudancas.natureza = e.natureza;
  if (e.supervisaoTexto !== undefined) mudancas.supervisaoTexto = e.supervisaoTexto;
  if (e.supervisaoEm !== undefined) mudancas.supervisaoEm = e.supervisaoEm;
  if (e.sessaoId !== undefined) {
    if (e.sessaoId) {
      const s = existe((await db.select().from(t.sessoes).where(eq(t.sessoes.id, e.sessaoId)))[0], "Sessão não encontrada");
      if (s.pacienteId !== n.pacienteId) throw new ErroDominio(400, "A sessão é de outro paciente.");
    }
    mudancas.sessaoId = e.sessaoId ?? null;
    mudancas.tipo = e.sessaoId ? "sessao" : "fixa";
  }
  await db.update(t.notas).set(mudancas).where(eq(t.notas.id, id));
  return atualizadoEm;
}

export async function excluirNota(db: Db, id: string) {
  const r = await db.delete(t.notas).where(eq(t.notas.id, id)).returning({ id: t.notas.id });
  if (!r.length) throw new ErroDominio(404, "Nota não encontrada");
}

/** Monta a consulta do Postgres: cada palavra vira prefixo ("sonh" acha "sonho"), todas obrigatórias. */
export function consultaBusca(q: string): string | null {
  const termos = q
    .normalize("NFC")
    .split(/\s+/)
    .map((p) => p.replace(/[^\p{L}\p{N}]/gu, ""))
    .filter(Boolean)
    .slice(0, 8);
  return termos.length ? termos.map((p) => `'${p}':*`).join(" & ") : null;
}

/** Busca nas notas (texto, supervisão e tags) e nos pontos fixos, sem acento e por prefixo. */
export async function buscar(db: Db, q: string, limite = 30): Promise<ResultadoBusca[]> {
  const consulta = consultaBusca(q);
  if (!consulta) return [];
  const r = await db.execute(sql`
    with q as (select to_tsquery('public.busca_pt', ${consulta}) as q),
    achados as (
      select 'nota' as origem, n.id as ref_id, n.paciente_id, n.texto || E'\\n' || n.supervisao_texto as texto, n.criado_em, ts_rank(n.busca, q.q) as nota
        from notas n, q where n.busca @@ q.q
      union all
      select 'fixos', p.id, p.id, p.pontos_fixos, null, ts_rank(p.busca, q.q)
        from pacientes p, q where p.busca @@ q.q
      order by nota desc, ref_id
      limit ${limite}
    )
    select a.origem, a.ref_id as "refId", a.paciente_id as "pacienteId", a.texto, a.criado_em as "criadoEm",
           ts_headline('public.busca_pt', a.texto, q.q, 'StartSel=[[, StopSel=]], MaxFragments=1, MaxWords=14, MinWords=7') as trecho
      from achados a, q order by a.nota desc, a.ref_id`);
  const linhas = (r as unknown as { rows: { origem: "nota" | "fixos"; refId: string; pacienteId: string; texto: string; trecho: string; criadoEm: string | Date | null }[] }).rows;
  return linhas.map(({ texto, trecho, criadoEm, ...r }) => ({
    ...r,
    trecho: comReticencias(trecho, texto),
    ...(criadoEm ? { criadoEm: new Date(criadoEm).toISOString() } : {}),
  }));
}

/** Marca com "…" as pontas em que o trecho corta o texto. */
function comReticencias(trecho: string, texto: string): string {
  const puro = trecho.replaceAll("[[", "").replaceAll("]]", "").trim();
  const todo = texto.trim();
  return `${todo.startsWith(puro) ? "" : "…"}${trecho.trim()}${todo.endsWith(puro) ? "" : "…"}`;
}

// ── Compromissos (agenda) ────────────────────────────────────

export async function listarCompromissos(db: Db): Promise<Compromisso[]> {
  const excecoes = new Map<string, Compromisso["excecoes"]>();
  for (const e of await db.select().from(t.compromissosExcecoes)) {
    excecoes.set(e.compromissoId, [
      ...(excecoes.get(e.compromissoId) ?? []),
      { data: e.data, cancelado: e.cancelado, inicio: e.inicio, duracaoMin: e.duracaoMin, titulo: e.titulo },
    ]);
  }
  return (await db
    .select()
    .from(t.compromissos)
    .orderBy(asc(t.compromissos.inicio), asc(t.compromissos.id)))
    .map((c) => ({
      id: c.id,
      tipo: c.tipo,
      titulo: c.titulo,
      categoria: c.categoria,
      inicio: c.inicio,
      duracaoMin: c.duracaoMin,
      fuso: c.fuso,
      recorrencia: c.recorrencia,
      excecoes: excecoes.get(c.id) ?? [],
    }));
}

export async function criarCompromisso(db: Db, e: CompromissoEntrada): Promise<string> {
  const id = novoId("c");
  await db.insert(t.compromissos)
    .values({
      id,
      tipo: e.tipo,
      titulo: e.titulo.trim(),
      categoria: (e.categoria ?? "").trim(),
      inicio: new Date(e.inicio).toISOString(),
      duracaoMin: e.duracaoMin,
      fuso: FUSO_CONSULTORIO,
      recorrencia: e.recorrencia ?? null,
    });
  return id;
}

/** Início original (sem exceção) da ocorrência da data civil `data`. */
function inicioOriginal(c: typeof t.compromissos.$inferSelect, data: string): string {
  const p = partesNoFuso(Date.parse(c.inicio), c.fuso);
  const [a, m, d] = data.split("-").map(Number) as [number, number, number];
  return new Date(instanteDeParede(a, m - 1, d, p.hora, p.minuto, c.fuso)).toISOString();
}

/** Desloca os dias de uma regra semanal (ex.: tudo um dia depois). */
function regraDeslocada(rrule: string, deltaDias: number): string {
  const r = lerRegra(rrule);
  if (r.freq !== "WEEKLY" || !r.dias.length || deltaDias % 7 === 0) return rrule;
  const dias = r.dias.map((d) => ((((d - 1 + deltaDias) % 7) + 7) % 7) + 1).sort((a, b) => a - b);
  return escreverRegra({ ...r, dias: [...new Set(dias)] });
}

/**
 * Muda uma ocorrência com o alcance escolhido: "este" vira exceção; "seguintes" encerra
 * a série na véspera e começa outra a partir desta; "todos" muda a série inteira.
 * Devolve o id do compromisso que ficou com a ocorrência.
 */
export async function alterarCompromisso(db: Db, id: string, e: CompromissoAlteracao): Promise<string> {
  return await db.transaction(async (tx) => {
    const c = existe((await tx.select().from(t.compromissos).where(eq(t.compromissos.id, id)))[0], "Compromisso não encontrado");
    const dataInicial = chaveDiaNoFuso(Date.parse(c.inicio), c.fuso);
    const excecao = (await tx
      .select()
      .from(t.compromissosExcecoes)
      .where(and(eq(t.compromissosExcecoes.compromissoId, id), eq(t.compromissosExcecoes.data, e.data))))[0];
    const original = inicioOriginal(c, e.data);
    const atual = excecao?.inicio ?? original;
    const novoInicio = e.inicio ? new Date(e.inicio).toISOString() : atual;
    const duracaoMin = e.duracaoMin ?? excecao?.duracaoMin ?? c.duracaoMin;
    const comuns = {
      ...(e.tipo ? { tipo: e.tipo } : {}),
      ...(e.titulo ? { titulo: e.titulo.trim() } : {}),
      ...(e.categoria !== undefined ? { categoria: e.categoria.trim() } : {}),
    };
    const alcance = !c.recorrencia ? "todos" : e.alcance === "seguintes" && e.data <= dataInicial ? "todos" : e.alcance;

    if (alcance === "este") {
      const valores = { cancelado: false, inicio: novoInicio, duracaoMin, titulo: e.titulo?.trim() ?? excecao?.titulo ?? null };
      await tx.insert(t.compromissosExcecoes)
        .values({ compromissoId: id, data: e.data, ...valores })
        .onConflictDoUpdate({ target: [t.compromissosExcecoes.compromissoId, t.compromissosExcecoes.data], set: valores });
      return id;
    }

    // O deslocamento é medido a partir de onde a ocorrência estava (com ou sem exceção).
    const deltaMs = Date.parse(novoInicio) - Date.parse(atual);
    const dataNova = chaveDiaNoFuso(Date.parse(novoInicio), c.fuso);
    const deltaDias = Math.round((Date.parse(dataNova + "T00:00:00Z") - Date.parse(chaveDiaNoFuso(Date.parse(atual), c.fuso) + "T00:00:00Z")) / 86_400_000);

    if (alcance === "todos") {
      const recorrencia = e.recorrencia !== undefined ? e.recorrencia : c.recorrencia ? regraDeslocada(c.recorrencia, deltaDias) : null;
      await tx.update(t.compromissos)
        .set({ ...comuns, inicio: new Date(Date.parse(c.inicio) + deltaMs).toISOString(), duracaoMin, recorrencia })
        .where(eq(t.compromissos.id, id));
      // Mudanças de horário pontuais perdem o sentido; cancelamentos ficam.
      if (deltaMs !== 0 || e.recorrencia !== undefined) {
        await tx.delete(t.compromissosExcecoes)
          .where(and(eq(t.compromissosExcecoes.compromissoId, id), eq(t.compromissosExcecoes.cancelado, false)));
      }
      return id;
    }

    // "seguintes": a série antiga para na véspera; a nova começa nesta ocorrência.
    const novoId_ = novoId("c");
    const recorrencia = e.recorrencia !== undefined ? e.recorrencia : regraMovida(c.recorrencia!, diaIso(e.data), diaIso(dataNova));
    await tx.update(t.compromissos).set({ recorrencia: regraAte(c.recorrencia!, e.data) }).where(eq(t.compromissos.id, id));
    await tx.delete(t.compromissosExcecoes)
      .where(and(eq(t.compromissosExcecoes.compromissoId, id), gte(t.compromissosExcecoes.data, e.data)));
    await tx.insert(t.compromissos)
      .values({
        id: novoId_,
        tipo: comuns.tipo ?? c.tipo,
        titulo: comuns.titulo ?? c.titulo,
        categoria: comuns.categoria ?? c.categoria,
        inicio: novoInicio,
        duracaoMin,
        fuso: c.fuso,
        recorrencia: recorrencia ? escreverRegra({ ...lerRegra(recorrencia), vezes: null }) : null,
      });
    return novoId_;
  });
}

/** A ocorrência da data vira uma sessão avulsa do paciente e sai dos compromissos. Devolve o id da sessão. */
export async function vincularCompromisso(db: Db, id: string, e: CompromissoVinculo, por: string = USUARIO_LOCAL): Promise<string> {
  return await db.transaction(async (tx) => {
    const c = existe((await tx.select().from(t.compromissos).where(eq(t.compromissos.id, id)))[0], "Compromisso não encontrado");
    const dataInicial = chaveDiaNoFuso(Date.parse(c.inicio), c.fuso);
    const excecao = (await tx
      .select()
      .from(t.compromissosExcecoes)
      .where(and(eq(t.compromissosExcecoes.compromissoId, id), eq(t.compromissosExcecoes.data, e.data))))[0];
    const datas = c.recorrencia ? datasDaRegra(c.recorrencia, dataInicial, e.data) : [dataInicial];
    if (!datas.includes(e.data) || excecao?.cancelado) throw new ErroDominio(404, "Este compromisso não acontece nesse dia.");
    const duracaoMin = excecao?.duracaoMin ?? c.duracaoMin;
    if (duracaoMin > 240) throw new ErroDominio(409, "Uma sessão pode ter no máximo 240 minutos. Encurte o compromisso antes de vincular.");
    const sessaoId = await criarSessaoAvulsa(
      tx as unknown as Db,
      { pacienteId: e.pacienteId, inicio: excecao?.inicio ?? inicioOriginal(c, e.data), duracaoMin, valor: e.valor },
      por,
    );
    await excluirCompromisso(tx as unknown as Db, id, { alcance: "este", data: e.data });
    return sessaoId;
  });
}

export async function excluirCompromisso(db: Db, id: string, e: CompromissoExclusao) {
  await db.transaction(async (tx) => {
    const c = existe((await tx.select().from(t.compromissos).where(eq(t.compromissos.id, id)))[0], "Compromisso não encontrado");
    const dataInicial = chaveDiaNoFuso(Date.parse(c.inicio), c.fuso);
    const tudo = !c.recorrencia || e.alcance === "todos" || (e.alcance === "seguintes" && e.data <= dataInicial);
    if (tudo) {
      await tx.delete(t.compromissos).where(eq(t.compromissos.id, id));
    } else if (e.alcance === "este") {
      await tx.insert(t.compromissosExcecoes)
        .values({ compromissoId: id, data: e.data, cancelado: true })
        .onConflictDoUpdate({ target: [t.compromissosExcecoes.compromissoId, t.compromissosExcecoes.data], set: { cancelado: true } });
    } else {
      await tx.update(t.compromissos).set({ recorrencia: regraAte(c.recorrencia!, e.data) }).where(eq(t.compromissos.id, id));
      await tx.delete(t.compromissosExcecoes)
        .where(and(eq(t.compromissosExcecoes.compromissoId, id), gte(t.compromissosExcecoes.data, e.data)));
    }
  });
}

// ── Cotações (câmbio só para exibição) ───────────────────────

export async function listarCotacoes(db: Db): Promise<Cotacao[]> {
  return (await db
    .select({ data: t.cotacoes.data, moeda: t.cotacoes.moeda, taxa: t.cotacoes.taxa, fonte: t.cotacoes.fonte })
    .from(t.cotacoes)
    .orderBy(asc(t.cotacoes.data), asc(t.cotacoes.moeda)))
    .filter((c): c is Cotacao => c.moeda !== "BRL");
}

/** Cotação digitada à mão: substitui a do Banco Central naquele dia. */
export async function definirCotacao(db: Db, c: Omit<Cotacao, "fonte">) {
  const valores = { taxa: c.taxa, fonte: "manual" as const };
  await db.insert(t.cotacoes).values({ ...c, ...valores }).onConflictDoUpdate({ target: [t.cotacoes.consultorioId, t.cotacoes.data, t.cotacoes.moeda], set: valores });
}

export async function excluirCotacao(db: Db, moeda: Moeda, data: string) {
  const r = await db.delete(t.cotacoes).where(and(eq(t.cotacoes.moeda, moeda), eq(t.cotacoes.data, data))).returning({ data: t.cotacoes.data });
  if (!r.length) throw new ErroDominio(404, "Cotação não encontrada");
}

/** Grava as cotações do Banco Central sem passar por cima das manuais. Devolve quantas entraram. */
export async function gravarCotacoesBcb(db: Db, lista: Cotacao[]): Promise<number> {
  if (!lista.length) return 0;
  const novas = await db
    .insert(t.cotacoes)
    .values(lista.map((c) => ({ ...c, fonte: "bcb" as const })))
    .onConflictDoNothing()
    .returning({ data: t.cotacoes.data });
  return novas.length;
}

/** Data mais antiga com dinheiro numa moeda (pagamento ou lançamento), para saber desde quando buscar. */
export async function primeiraDataNaMoeda(db: Db, moeda: Moeda): Promise<string | null> {
  const a = (await db.select({ d: sql<string | null>`min(${t.pagamentos.data})::text` }).from(t.pagamentos).where(eq(t.pagamentos.moeda, moeda)))[0]?.d ?? null;
  const b = (await db.select({ d: sql<string | null>`min(${t.lancamentos.data})::text` }).from(t.lancamentos).where(eq(t.lancamentos.moeda, moeda)))[0]?.d ?? null;
  return [a, b].filter((x): x is string => !!x).sort()[0] ?? null;
}

/**
 * Busca o PTAX (fechamento) no Banco Central. Só sai da máquina a moeda e o período;
 * nada do consultório. `buscar` é injetável para testes.
 */
export async function buscarPtax(moeda: Exclude<Moeda, "BRL">, de: string, ate: string, buscar: typeof fetch = fetch): Promise<Cotacao[]> {
  const mdY = (d: string) => `${d.slice(5, 7)}-${d.slice(8, 10)}-${d.slice(0, 4)}`;
  const url =
    "https://olinda.bcb.gov.br/olinda/servico/PTAX/versao/v1/odata/CotacaoMoedaPeriodo(moeda=@moeda,dataInicial=@dataInicial,dataFinalCotacao=@dataFinalCotacao)" +
    `?@moeda='${moeda}'&@dataInicial='${mdY(de)}'&@dataFinalCotacao='${mdY(ate)}'&$format=json&$select=cotacaoVenda,dataHoraCotacao,tipoBoletim`;
  const r = await buscar(url, { signal: AbortSignal.timeout(20_000) });
  if (!r.ok) throw new ErroDominio(409, `O Banco Central não respondeu (${r.status}). Tente de novo mais tarde ou digite a cotação.`);
  return lerPtax(await r.json(), moeda);
}
