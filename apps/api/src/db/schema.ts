/**
 * Esquema do banco (PostgreSQL). Valores monetários SEMPRE em centavos (inteiro) + código
 * da moeda. Instantes em `timestamptz(3)`, lidos como ISO UTC; datas civis em `date`,
 * lidas como "yyyy-MM-dd".
 *
 * Toda tabela de um consultório tem `consultorio_id` com Row-Level Security: a conexão só
 * enxerga e grava linhas do consultório em `app.consultorio_id` (ver `noConsultorio`). O
 * default da coluna vem dessa mesma variável, então o serviço não precisa preenchê-la.
 */
import { sql } from "drizzle-orm";
import { boolean, customType, date, index, integer, jsonb, pgPolicy, pgRole, pgTable, primaryKey, text, uniqueIndex } from "drizzle-orm/pg-core";
import {
  ACOES_ACESSO,
  COBRANCAS,
  ESTADOS_SESSAO,
  MEIOS_PAGAMENTO,
  MODALIDADES,
  MOEDAS,
  ORIGENS,
  STATUS_PACIENTE,
  TIPOS_CONTA,
  TIPOS_LANCAMENTO,
  PAPEIS,
  TIPOS_COMPROMISSO,
  TITULOS_SESSAO,
  TIPOS_NOTA,
} from "@consultorio/shared";

/** Instante: `timestamptz(3)` no banco, string ISO UTC ("…Z") no código. */
const instante = customType<{ data: string; driverData: string | Date }>({
  dataType: () => "timestamp(3) with time zone",
  fromDriver: (v) => new Date(v).toISOString(),
});
/** Data civil "yyyy-MM-dd". */
const dataCivil = (nome: string) => date(nome, { mode: "string" });

const criadoEm = () => instante("criado_em").notNull().default(sql`now()`);

/** Papel usado pelas requisições: sem posse das tabelas, então as políticas de RLS valem. */
export const papelApp = pgRole("consultorio_app").existing();

const CONSULTORIO_ATUAL = sql`current_setting('app.consultorio_id', true)`;

/** A que consultório a linha pertence (default: o da conexão). */
const doConsultorio = () =>
  text("consultorio_id")
    .notNull()
    .default(CONSULTORIO_ATUAL)
    .references(() => consultorios.id, { onDelete: "cascade" });

/** Só linhas do consultório da conexão, para ler e para gravar. */
const isolado = (condicao = sql`consultorio_id = current_setting('app.consultorio_id', true)`) =>
  pgPolicy("do_consultorio", { as: "permissive", for: "all", to: papelApp, using: condicao, withCheck: condicao });

/**
 * Quem criou / alterou por último (id de `usuarios`; null = o sistema, ex.: a grade) e
 * quando foi a última alteração (o serviço preenche).
 */
const autoria = () => ({
  atualizadoEm: instante("atualizado_em"),
  criadoPor: text("criado_por"),
  atualizadoPor: text("atualizado_por"),
});

/** Id do dispositivo, pasta e data do último backup. É da instalação, não de um consultório. */
export const metaSistema = pgTable("meta_sistema", {
  chave: text("chave").primaryKey(),
  valor: text("valor").notNull(),
});

export const pacientes = pgTable(
  "pacientes",
  {
    consultorioId: doConsultorio(),
    id: text("id").primaryKey(),
    nome: text("nome").notNull(),
    apelido: text("apelido").notNull(),
    contato: text("contato"),
    origem: text("origem", { enum: ORIGENS }).notNull(),
    modalidade: text("modalidade", { enum: MODALIDADES }).notNull(),
    status: text("status", { enum: STATUS_PACIENTE }).notNull(),
    inicioEm: dataCivil("inicio_em").notNull(),
    fuso: text("fuso").notNull(),
    pontosFixos: text("pontos_fixos").notNull().default(""),
    /** Arquivado = some das listas, mas o prontuário fica guardado (CFP: 5 anos). */
    arquivadoEm: instante("arquivado_em"),
    criadoEm: criadoEm(),
    ...autoria(),
  },
  (t) => [index("pacientes_status").on(t.status), index("pacientes_consultorio").on(t.consultorioId), isolado()],
);

export const contratos = pgTable(
  "contratos",
  {
    consultorioId: doConsultorio(),
    id: text("id").primaryKey(),
    pacienteId: text("paciente_id").notNull().references(() => pacientes.id, { onDelete: "cascade" }),
    /** JSON: [1..7] ISO, um item por sessão semanal. */
    diasSemana: jsonb("dias_semana").$type<number[]>().notNull(),
    /** "HH:mm" no fuso do consultório. */
    horario: text("horario").notNull(),
    /** JSON { "1".."7": "HH:mm" }: horário próprio de alguns dias. null = todos em `horario`. */
    horariosDia: jsonb("horarios_dia").$type<Record<string, string>>(),
    duracaoMin: integer("duracao_min").notNull(),
    valorCentavos: integer("valor_centavos").notNull(),
    moeda: text("moeda", { enum: MOEDAS }).notNull(),
    cobranca: text("cobranca", { enum: COBRANCAS }).notNull(),
    politicaFaltas: text("politica_faltas").notNull().default(""),
    vigenteDe: dataCivil("vigente_de").notNull(),
    vigenteAte: dataCivil("vigente_ate"),
    criadoEm: criadoEm(),
  },
  (t) => [index("contratos_paciente").on(t.pacienteId), index("contratos_consultorio").on(t.consultorioId), isolado()],
);

export const sessoes = pgTable(
  "sessoes",
  {
    consultorioId: doConsultorio(),
    id: text("id").primaryKey(),
    pacienteId: text("paciente_id").notNull().references(() => pacientes.id, { onDelete: "cascade" }),
    /** null = sessão avulsa. */
    contratoId: text("contrato_id").references(() => contratos.id, { onDelete: "set null" }),
    /**
     * Vaga da grade que gerou a sessão ("2026-11-04#1"). Única por contrato: mesmo
     * remarcada ou cancelada, a vaga não é gerada de novo.
     */
    vaga: text("vaga"),
    inicio: instante("inicio").notNull(),
    duracaoMin: integer("duracao_min").notNull(),
    estado: text("estado", { enum: ESTADOS_SESSAO }).notNull(),
    valorCentavos: integer("valor_centavos").notNull(),
    moeda: text("moeda", { enum: MOEDAS }).notNull(),
    criadoEm: criadoEm(),
    ...autoria(),
  },
  (t) => [
    index("sessoes_paciente").on(t.pacienteId),
    index("sessoes_inicio").on(t.consultorioId, t.inicio),
    uniqueIndex("sessoes_vaga").on(t.contratoId, t.vaga), isolado()],
);

export const contas = pgTable("contas", {
  /** Ordem de cadastro: a primeira conta corrente da moeda é a padrão. */
  ordem: integer("ordem").generatedAlwaysAsIdentity(),
  consultorioId: doConsultorio(),
  id: text("id").primaryKey(),
  nome: text("nome").notNull(),
  instituicao: text("instituicao").notNull(),
  pais: text("pais").notNull(),
  moeda: text("moeda", { enum: MOEDAS }).notNull(),
  tipo: text("tipo", { enum: TIPOS_CONTA }).notNull(),
  ativa: boolean("ativa").notNull().default(true),
}, (t) => [index("contas_consultorio").on(t.consultorioId), isolado()]);

export const pagamentos = pgTable(
  "pagamentos",
  {
    consultorioId: doConsultorio(),
    id: text("id").primaryKey(),
    pacienteId: text("paciente_id").notNull().references(() => pacientes.id, { onDelete: "cascade" }),
    valorCentavos: integer("valor_centavos").notNull(),
    moeda: text("moeda", { enum: MOEDAS }).notNull(),
    data: dataCivil("data").notNull(),
    meio: text("meio", { enum: MEIOS_PAGAMENTO }).notNull(),
    contaId: text("conta_id").notNull().references(() => contas.id),
    observacao: text("observacao").notNull().default(""),
    /** Recibo emitido (ex.: Receita Saúde) em "yyyy-MM-dd"; null = ainda não. */
    reciboEm: dataCivil("recibo_em"),
    reciboNumero: text("recibo_numero").notNull().default(""),
    criadoEm: criadoEm(),
    ...autoria(),
  },
  (t) => [index("pagamentos_paciente").on(t.pacienteId), index("pagamentos_consultorio").on(t.consultorioId), isolado()],
);

/** Quais sessões um pagamento quita. Cada sessão é quitada por no máximo um pagamento. */
export const pagamentoSessoes = pgTable(
  "pagamento_sessoes",
  {
    consultorioId: doConsultorio(),
    pagamentoId: text("pagamento_id").notNull().references(() => pagamentos.id, { onDelete: "cascade" }),
    sessaoId: text("sessao_id").notNull().references(() => sessoes.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.pagamentoId, t.sessaoId] }), uniqueIndex("pagamento_sessoes_sessao").on(t.sessaoId), index("pagamento_sessoes_consultorio").on(t.consultorioId), isolado()],
);

/** Feriados e folgas: a grade não gera sessão nesses dias. */
export const feriados = pgTable("feriados", {
  consultorioId: doConsultorio(),
  data: dataCivil("data").notNull(),
  descricao: text("descricao").notNull(),
}, (t) => [primaryKey({ columns: [t.consultorioId, t.data] }), isolado()]);

/**
 * Notas clínicas (dado sensível). A coluna gerada `busca` (tsvector) e a de `pacientes` não
 * estão aqui de propósito, para não saírem nas leituras: ver a migração 0001.
 */
export const notas = pgTable(
  "notas",
  {
    consultorioId: doConsultorio(),
    id: text("id").primaryKey(),
    pacienteId: text("paciente_id").notNull().references(() => pacientes.id, { onDelete: "cascade" }),
    sessaoId: text("sessao_id").references(() => sessoes.id, { onDelete: "set null" }),
    tipo: text("tipo", { enum: TIPOS_NOTA }).notNull(),
    texto: text("texto").notNull(),
    tags: jsonb("tags").$type<string[]>().notNull().default([]),
    levarSupervisao: boolean("levar_supervisao").notNull().default(false),
    /** documental = poderia ser exigido; pessoal = anotação do analista. */
    natureza: text("natureza", { enum: ["documental", "pessoal"] }).notNull(),
    /** O que foi discutido na supervisão (só faz sentido com levar_supervisao). */
    supervisaoTexto: text("supervisao_texto").notNull().default(""),
    /** Data civil em que foi discutida; null = ainda a levar. */
    supervisaoEm: dataCivil("supervisao_em"),
    criadoEm: criadoEm(),
    atualizadoEm: instante("atualizado_em").notNull().default(sql`now()`),
    criadoPor: text("criado_por"),
    atualizadoPor: text("atualizado_por"),
  },
  (t) => [index("notas_paciente").on(t.pacienteId), index("notas_sessao").on(t.sessaoId), index("notas_consultorio").on(t.consultorioId), isolado()],
);

/**
 * Finanças v0: lançamentos manuais (aluguel, supervisão…). Pagamentos de pacientes
 * já são entradas por si e não são copiados para cá.
 */
export const lancamentos = pgTable(
  "lancamentos",
  {
    consultorioId: doConsultorio(),
    id: text("id").primaryKey(),
    data: dataCivil("data").notNull(),
    tipo: text("tipo", { enum: TIPOS_LANCAMENTO }).notNull(),
    descricao: text("descricao").notNull(),
    /** Sempre positivo; o sentido vem de `tipo`. */
    valorCentavos: integer("valor_centavos").notNull(),
    moeda: text("moeda", { enum: MOEDAS }).notNull(),
    categoria: text("categoria").notNull(),
    fixo: boolean("fixo").notNull().default(false),
    /** Série de um fixo mensal (id do primeiro lançamento). */
    serieId: text("serie_id"),
    criadoEm: criadoEm(),
  },
  (t) => [index("lancamentos_data").on(t.consultorioId, t.data), index("lancamentos_serie").on(t.serieId), isolado()],
);

/**
 * Compromissos e bloqueios da agenda (supervisão, análise, folgas…): o que não é
 * sessão de paciente. `recorrencia` é uma RRULE do Google (sem "RRULE:"); null = única.
 */
export const compromissos = pgTable(
  "compromissos",
  {
    consultorioId: doConsultorio(),
    id: text("id").primaryKey(),
    tipo: text("tipo", { enum: TIPOS_COMPROMISSO }).notNull(),
    titulo: text("titulo").notNull(),
    categoria: text("categoria").notNull(),
    /** Início da primeira ocorrência (ISO UTC). */
    inicio: instante("inicio").notNull(),
    duracaoMin: integer("duracao_min").notNull(),
    fuso: text("fuso").notNull(),
    recorrencia: text("recorrencia"),
    criadoEm: criadoEm(),
  },
  (t) => [index("compromissos_inicio").on(t.consultorioId, t.inicio), isolado()],
);

/** "Só este evento": uma ocorrência movida, encurtada, renomeada ou cancelada. */
export const compromissosExcecoes = pgTable(
  "compromissos_excecoes",
  {
    consultorioId: doConsultorio(),
    compromissoId: text("compromisso_id").notNull().references(() => compromissos.id, { onDelete: "cascade" }),
    /** Data civil original da ocorrência. */
    data: dataCivil("data").notNull(),
    cancelado: boolean("cancelado").notNull().default(false),
    inicio: instante("inicio"),
    duracaoMin: integer("duracao_min"),
    titulo: text("titulo"),
  },
  (t) => [primaryKey({ columns: [t.compromissoId, t.data] }), index("compromissos_excecoes_consultorio").on(t.consultorioId), isolado()],
);

/** Cotações para exibir valores convertidos (PTAX do Banco Central ou manual). */
export const cotacoes = pgTable(
  "cotacoes",
  {
    consultorioId: doConsultorio(),
    data: dataCivil("data").notNull(),
    moeda: text("moeda", { enum: MOEDAS }).notNull(),
    /** Reais por 1 unidade × 10.000 (5,4618 → 54618). */
    taxa: integer("taxa").notNull(),
    fonte: text("fonte", { enum: ["bcb", "manual"] }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.consultorioId, t.data, t.moeda] }), isolado()],
);

// ── Consultórios, usuários e papéis ──────────────────────────
// Local: um consultório e um usuário fixos (migração 0001). Com o login (Fase 6.3),
// `uid_externo` guarda o id do Identity Platform.

export const consultorios = pgTable("consultorios", {
  id: text("id").primaryKey(),
  nome: text("nome").notNull(),
  fuso: text("fuso").notNull(),
  moedaPrincipal: text("moeda_principal", { enum: MOEDAS }).notNull().default("BRL"),
  criadoEm: criadoEm(),
}, () => [isolado(sql`id = current_setting('app.consultorio_id', true)`)]);

export const usuarios = pgTable(
  "usuarios",
  {
    id: text("id").primaryKey(),
    uidExterno: text("uid_externo"),
    nome: text("nome").notNull(),
    email: text("email").notNull(),
    criadoEm: criadoEm(),
  },
  (t) => [uniqueIndex("usuarios_email").on(t.email), uniqueIndex("usuarios_uid").on(t.uidExterno), isolado(sql`exists (select 1 from membros m where m.usuario_id = usuarios.id and m.consultorio_id = current_setting('app.consultorio_id', true))`)],
);

export const membros = pgTable(
  "membros",
  {
    consultorioId: text("consultorio_id").notNull().references(() => consultorios.id, { onDelete: "cascade" }),
    usuarioId: text("usuario_id").notNull().references(() => usuarios.id, { onDelete: "cascade" }),
    papel: text("papel", { enum: PAPEIS }).notNull(),
    criadoEm: criadoEm(),
  },
  (t) => [primaryKey({ columns: [t.consultorioId, t.usuarioId] }), isolado()],
);

/** Convite para entrar no consultório. Do link, fica só o hash: quem lê o banco não consegue usá-lo. */
export const convites = pgTable(
  "convites",
  {
    id: text("id").primaryKey(),
    consultorioId: doConsultorio(),
    email: text("email").notNull(),
    papel: text("papel", { enum: PAPEIS }).notNull(),
    tokenHash: text("token_hash").notNull(),
    expiraEm: instante("expira_em").notNull(),
    aceitoEm: instante("aceito_em"),
    criadoPor: text("criado_por"),
    criadoEm: criadoEm(),
  },
  (t) => [uniqueIndex("convites_token").on(t.tokenHash), index("convites_consultorio").on(t.consultorioId), isolado()],
);

/** Aparência e fusos de cada pessoa. JSON validado na leitura. */
export const preferencias = pgTable(
  "preferencias",
  {
    consultorioId: doConsultorio(),
    usuarioId: text("usuario_id").notNull().references(() => usuarios.id, { onDelete: "cascade" }),
    dados: jsonb("dados").$type<Record<string, unknown>>().notNull(),
  },
  (t) => [primaryKey({ columns: [t.consultorioId, t.usuarioId] }), isolado()],
);

/** Configurações do consultório (antes no meta_sistema). JSON validado na leitura. */
export const configuracoes = pgTable("configuracoes", {
  consultorioId: text("consultorio_id").primaryKey().references(() => consultorios.id, { onDelete: "cascade" }),
  moedas: jsonb("moedas").$type<string[]>().notNull().default([]),
  mensagens: jsonb("mensagens").$type<Record<string, string>>(),
  horarioAtendimento: jsonb("horario_atendimento").$type<unknown[]>(),
  atualizadoEm: instante("atualizado_em").notNull().default(sql`now()`),
}, () => [isolado()]);

/**
 * Registro de acesso a dados de pacientes (quem abriu o quê e quando), visível para o
 * dono. SIGILO: guarda só ids e a ação, nunca o conteúdo nem o termo buscado.
 */
export const acessos = pgTable(
  "acessos",
  {
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    consultorioId: text("consultorio_id").notNull().references(() => consultorios.id, { onDelete: "cascade" }),
    usuarioId: text("usuario_id").notNull(),
    acao: text("acao", { enum: ACOES_ACESSO }).notNull(),
    pacienteId: text("paciente_id"),
    em: instante("em").notNull(),
  },
  (t) => [index("acessos_em").on(t.consultorioId, t.em), isolado()],
);

// ── Google Agenda ────────────────────────────────────────────
// Uma conexão por pessoa e consultório. Na versão local a conexão é SIMULADA (nada sai
// da máquina); na Fase 6.6 o refresh token (cifrado com Cloud KMS) faz a chamada real.

export const integracoesGoogle = pgTable(
  "integracoes_google",
  {
    id: text("id").primaryKey(),
    consultorioId: text("consultorio_id").notNull().references(() => consultorios.id, { onDelete: "cascade" }),
    usuarioId: text("usuario_id").notNull(),
    emailGoogle: text("email_google").notNull(),
    calendarioId: text("calendario_id").notNull(),
    calendarioNome: text("calendario_nome").notNull(),
    /** Cifrado (KMS) na 6.6; null na simulação. */
    refreshTokenCifrado: text("refresh_token_cifrado"),
    /** Como a sessão aparece no Google. */
    tituloSessao: text("titulo_sessao", { enum: TITULOS_SESSAO }).notNull().default("iniciais"),
    simulada: boolean("simulada").notNull().default(true),
    ultimoSyncEm: instante("ultimo_sync_em"),
    erro: text("erro"),
    criadoEm: criadoEm(),
  },
  (t) => [uniqueIndex("integracoes_google_pessoa").on(t.consultorioId, t.usuarioId), isolado()],
);

/** Sessão/compromisso do app ↔ evento no Google. */
export const eventosAgenda = pgTable(
  "eventos_agenda",
  {
    consultorioId: doConsultorio(),
    integracaoId: text("integracao_id").notNull().references(() => integracoesGoogle.id, { onDelete: "cascade" }),
    origem: text("origem", { enum: ["sessao", "compromisso"] }).notNull(),
    origemId: text("origem_id").notNull(),
    googleEventoId: text("google_evento_id").notNull(),
    etag: text("etag"),
    sincronizadoEm: instante("sincronizado_em").notNull(),
  },
  (t) => [primaryKey({ columns: [t.integracaoId, t.origem, t.origemId] }), index("eventos_agenda_consultorio").on(t.consultorioId), isolado()],
);

/**
 * Fila de saída (outbox): toda mudança em sessão ou compromisso entra aqui por trigger
 * (migração 0001), na mesma transação, e só se houver agenda conectada. Um worker repassa
 * ao Google (local: no processo; nuvem: Cloud Tasks).
 */
export const filaSaida = pgTable(
  "fila_saida",
  {
    consultorioId: doConsultorio(),
    id: integer("id").primaryKey().generatedAlwaysAsIdentity(),
    origem: text("origem", { enum: ["sessao", "compromisso"] }).notNull(),
    origemId: text("origem_id").notNull(),
    criadoEm: criadoEm(),
    processadoEm: instante("processado_em"),
    tentativas: integer("tentativas").notNull().default(0),
    erro: text("erro"),
  },
  (t) => [index("fila_saida_pendentes").on(t.consultorioId, t.processadoEm, t.id), isolado()],
);
