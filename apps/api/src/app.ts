import { randomUUID } from "node:crypto";
import { OpenAPIHono, z } from "@hono/zod-openapi";
import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";
import {
  acessoSchema,
  compromissoAlteracaoSchema,
  compromissoEntradaSchema,
  compromissoExclusaoSchema,
  compromissoSchema,
  configuracoesSchema,
  contaSchema,
  conviteAbertoSchema,
  conviteEntradaSchema,
  conviteSchema,
  contratoEntradaSchema,
  contratoSchema,
  cotacaoSchema,
  estadoIntegracaoSchema,
  feriadoEntradaSchema,
  feriadoSchema,
  horarioAtendimentoSchema,
  lancamentoEntradaSchema,
  lancamentoPatchSchema,
  lancamentoSchema,
  membroSchema,
  mensagensSchema,
  modoAcessoSchema,
  MOEDA_PRINCIPAL,
  moedaSchema,
  notaEntradaSchema,
  notaPatchSchema,
  notaSchema,
  pacienteEntradaSchema,
  pacienteSchema,
  pagamentoEntradaSchema,
  pagamentoSchema,
  podeLerClinico,
  preferenciasParciaisSchema,
  reciboEntradaSchema,
  resultadoBuscaSchema,
  sessaoAvulsaSchema,
  sessoesAvulsasSchema,
  sessoesExclusaoSchema,
  compromissoVinculoSchema,
  sessaoPatchSchema,
  sessaoSchema,
  sessaoSeguintesSchema,
  sessaoUsuarioSchema,
  TIPOS_CONTA,
  TITULOS_SESSAO,
  type Contexto,
} from "@consultorio/shared";
import * as acesso from "./acesso";
import { ambienteDeTeste, lerLogin } from "./infra/config";
import { dentroDoLimite, enderecoDe } from "./infra/limite";
import { comCampos, comId, documentoOpenApi, feito, feitoSchema, paginacao, paginaDe, pdf, rota, rotaComCorpo } from "./contrato";
import { sql } from "drizzle-orm";
import { noConsultorio, type Db } from "./db/conexao";
import { bancoAtual, carregarFicticio } from "./estado";
import { agora } from "./infra/relogio";
import * as srv from "./servico";
import * as backup from "./backup";
import { gerarProntuario } from "./prontuario";
import * as google from "./agendaGoogle";
import { log } from "./infra/log";
import { SenhaOuArquivoInvalido } from "./infra/cofre";

type Env = {
  Variables: {
    ctx: Contexto;
    /** Transação da requisição, já presa ao consultório. */
    db: Db;
    /** Só nas rotas de SEM_TRANSACAO: transações curtas no consultório e a conexão do dono (backup). */
    executar: google.Executor;
    dono: Db;
    /** Com login: a conta do token (que pode ainda não ser membro de nada). */
    identidade: acesso.Identidade;
  };
};

/**
 * As rotas são declaradas com o contrato (`rota()`, em contrato.ts): validam a entrada, têm o
 * tipo da resposta conferido pelo TypeScript e geram o OpenAPI (GET /api/openapi.json).
 */
export const app = new OpenAPIHono<Env>({
  defaultHook: (r) => {
    if (!r.success) throw r.error; // vira 400 no onError
  },
}).basePath("/api");

// ── Log de cada requisição ───────────────────────────────────
// Só método, padrão da rota, status e tempo. Nunca corpo, query ou ids.
app.use("*", async (c, next) => {
  const inicio = performance.now();
  const id = c.req.header("x-request-id") ?? randomUUID().slice(0, 8);
  c.header("x-request-id", id);
  await next();
  log(c.res.status >= 500 ? "erro" : "info", "requisicao", {
    metodo: c.req.method,
    rota: c.req.routePath,
    status: c.res.status,
    ms: Math.round(performance.now() - inicio),
    req: id,
  });
});

// ── Defesas de borda ─────────────────────────────────────────
// Sem login (versão local) ou com o emulador, a API só atende esta máquina:
//   1) Host: só loopback (protege contra DNS rebinding).
//   2) Sem login, cabeçalho próprio em toda chamada: outro site não consegue enviá-lo sem
//      preflight de CORS, que esta API nunca autoriza.
// Com login, toda chamada leva o ID token no Authorization (que o navegador nunca manda sozinho).

const login = lerLogin();
const teste = ambienteDeTeste();
/** Com o Identity Platform de verdade: fora desta máquina. */
const naNuvem = !!login && !login.emulador;

const LIVRES = new Set(["/api/health", "/api/pronto", "/api/acesso"]);
/** Só o token do convite: quem o abre ainda não tem conta. */
const SEM_CONTA = new Set(["/api/convites/abrir"]);
/** Só na versão local: mexem no banco inteiro ou em pastas do servidor. */
const SO_LOCAL = /^\/api\/(backup(\/.*)?|dados-ficticios)$/;

function ipDe(c: Context<Env>): string {
  let conexao: string | undefined;
  try {
    conexao = getConnInfo(c).remote.address;
  } catch {
    // chamada direta, nos testes
  }
  return enderecoDe(conexao, c.req.header("x-forwarded-for"));
}
const limitar = (chave: string, maximo: number) => {
  if (!dentroDoLimite(chave, maximo)) throw new srv.ErroDominio(429, "Muitas tentativas. Espere um minuto e tente de novo.");
};

app.use("*", async (c, next) => {
  c.header("Cache-Control", "no-store");
  if (!naNuvem) {
    const host = (c.req.header("host") ?? "").replace(/:\d+$/, "");
    if (host !== "127.0.0.1" && host !== "localhost") return c.json({ erro: "Host não permitido" }, 403);
  }
  if (LIVRES.has(c.req.path)) return next();
  if (!login) {
    if (c.req.header("x-consultorio") !== "1") return c.json({ erro: "Cabeçalho ausente" }, 403);
    return next();
  }
  if (naNuvem && SO_LOCAL.test(c.req.path)) throw new srv.ErroDominio(403, "Disponível só na versão local.");
  if (SEM_CONTA.has(c.req.path)) {
    limitar(`convite:${ipDe(c)}`, 30);
    return next();
  }
  const token = /^Bearer (.+)$/.exec(c.req.header("authorization") ?? "")?.[1];
  try {
    if (!token) throw new srv.ErroDominio(401, "Entre na sua conta para continuar.", "entrar");
    c.set("identidade", await acesso.verificarToken(token, login));
  } catch (e) {
    // Só conta quem foi recusado: um token válido nunca esbarra neste limite.
    if (e instanceof srv.ErroDominio && e.status === 401) limitar(`recusado:${ipDe(c)}`, 60);
    throw e;
  }
  limitar(`conta:${c.get("identidade").uid}`, 600);
  await next();
});

app.onError((err, c) => {
  if (err instanceof ZodError) return c.json({ erro: err.issues[0]?.message ?? "Dados inválidos" }, 400);
  if (err instanceof srv.ErroDominio) return c.json({ erro: err.message, ...(err.codigo ? { codigo: err.codigo } : {}) }, err.status);
  if (err instanceof SenhaOuArquivoInvalido) return c.json({ erro: err.message }, 400);
  if (err instanceof HTTPException && err.status === 400) return c.json({ erro: "JSON inválido" }, 400);
  // SIGILO: só o tipo do erro e a rota; nunca a mensagem (pode conter dados) nem o corpo.
  log("erro", "erro_interno", { metodo: c.req.method, rota: c.req.routePath, tipo: err instanceof Error ? err.name : "desconhecido" });
  return c.json({ erro: "Erro interno" }, 500);
});

/** Vivo: o processo responde (sem tocar no banco). */
app.get("/health", (c) => c.json({ ok: true, moedaPrincipal: MOEDA_PRINCIPAL }));
/** Pronto: o banco abre e responde (para o Cloud Run e o Docker saberem quando mandar tráfego). */
app.get("/pronto", async (c) => {
  try {
    await (await bancoAtual()).db.execute(sql`select 1`);
    return c.json({ ok: true });
  } catch {
    return c.json({ ok: false }, 503);
  }
});

/** Como entrar neste servidor: a tela pergunta antes de tudo. */
app.openapi(rota("get", "/acesso", { tag: "Conta", resumo: "Como entrar neste servidor", publica: true, resposta: modoAcessoSchema }), (c) =>
  c.json(
    login
      ? { modo: "login" as const, projeto: login.projeto, chave: login.chave, dominio: login.dominio, teste, emulador: login.emulador ? `http://${login.emulador}` : null }
      : { modo: "local" as const, teste },
    200,
  ),
);

/** O contrato desta API (OpenAPI 3.1). O mesmo vai versionado em docs/openapi.json. */
app.get("/openapi.json", (c) => c.json(documentoOpenApi(app)));

// Daqui para baixo, todas as rotas usam o banco (aberto na primeira chamada).

/** Falam com o Google, o Banco Central ou o banco inteiro: abrem as próprias transações, com `executar`. */
const SEM_TRANSACAO = /^\/api\/(cotacoes\/atualizar|integracoes\/google\/(sincronizar|desconectar)|backup(\/.*)?)$/;
/** GETs que gravam: geram as sessões das próximas semanas. */
const GET_QUE_GRAVA = new Set(["/api/sessoes", "/api/consultorio"]);

// ── Entrar por convite (antes de haver consultório) ──────────
// O token vai no corpo, nunca no endereço, para não ficar em registros de acesso.

const tokenConvite = z.string().min(20).max(100);
app.openapi(rotaComCorpo("post", "/convites/abrir", { tag: "Conta", resumo: "Dados do convite do link", publica: true, corpo: z.object({ token: tokenConvite }), resposta: conviteAbertoSchema }), async (c) =>
  c.json(await acesso.abrirConvite((await bancoAtual()).db, c.req.valid("json").token), 200),
);
app.openapi(
  rotaComCorpo("post", "/convites/aceitar", { tag: "Conta", resumo: "Entra no consultório com a conta atual", corpo: z.object({ token: tokenConvite, nome: z.string().trim().max(120).optional() }), resposta: feitoSchema }),
  async (c) => {
    if (!login) throw new srv.ErroDominio(409, "A versão local não usa convites.");
    const e = c.req.valid("json");
    await acesso.aceitarConvite((await bancoAtual()).db, c.get("identidade"), e.token, e.nome || undefined);
    return c.json(feito, 200);
  },
);

/** Desfaz a transação de uma requisição que terminou em erro (a resposta já está pronta). */
class Desfazer extends Error {}

/**
 * Uma transação por requisição, presa ao consultório de quem chama (RLS). Se a rota falhar,
 * tudo o que ela gravou é desfeito.
 */
app.use("*", async (c, next) => {
  const { db: dono } = await bancoAtual();
  // Quem está usando e em qual consultório: pelo token ou, na versão local, o usuário fixo.
  const quem = login ? await acesso.contextoDe(dono, c.get("identidade")) : null;
  const consultorioId = quem?.consultorioId ?? srv.CONSULTORIO_LOCAL;
  if (SEM_TRANSACAO.test(c.req.path)) {
    const executar: google.Executor = (fn) => noConsultorio(dono, consultorioId, fn);
    c.set("dono", dono);
    c.set("executar", executar);
    c.set("ctx", quem ?? (await executar(srv.contextoLocal)));
    exigirPapel(c);
    return next();
  }
  try {
    await noConsultorio(
      dono,
      consultorioId,
      async (tx) => {
        c.set("db", tx);
        c.set("ctx", quem ?? (await srv.contextoLocal(tx)));
        exigirPapel(c);
        await next();
        if (c.error) throw new Desfazer();
      },
      { escrita: c.req.method !== "GET" || GET_QUE_GRAVA.has(c.req.path) },
    );
  } catch (e) {
    if (!(e instanceof Desfazer)) throw e;
  }
});

const db = (c: Context<Env>) => c.get("db");
const ctx = (c: Context<Env>) => c.get("ctx");

/** Rotas que só o dono usa: pessoas, registro de acesso e o que mexe no consultório inteiro. */
const SO_DONO = /^\/api\/(convites|membros|acessos|backup)(\/.*)?$/;

function exigirPapel(c: Context<Env>) {
  const { papel } = ctx(c);
  const { method, path } = c.req;
  // Abrir uma ficha é anotado por quem atende; ler o registro é só do dono.
  if (papel !== "dono" && SO_DONO.test(path) && !(method === "POST" && path === "/api/acessos")) throw new srv.ErroDominio(403, "Só o dono do consultório pode fazer isso.");
  if (papel !== "dono" && method === "DELETE" && /^\/api\/pacientes\/[^/]+$/.test(path)) throw new srv.ErroDominio(403, "Só o dono exclui um paciente. Você pode arquivar.");
  // O suporte vê a conta e a agenda, mas não altera nada (só as próprias preferências).
  if (papel === "suporte" && method !== "GET" && path !== "/api/preferencias") throw new srv.ErroDominio(403, "O papel de suporte só consulta.");
}

/** Notas, prontuário e busca são só para quem atende (o suporte não lê). */
function exigirClinico(c: Context<Env>) {
  if (!podeLerClinico(ctx(c).papel)) throw new srv.ErroDominio(403, "Seu papel não dá acesso a dados clínicos.");
}
app.use("/notas/*", async (c, next) => {
  exigirClinico(c);
  await next();
});
app.use("/notas", async (c, next) => {
  exigirClinico(c);
  await next();
});
app.use("/busca", async (c, next) => {
  exigirClinico(c);
  await next();
});
app.use("/pacientes/:id/prontuario.pdf", async (c, next) => {
  exigirClinico(c);
  await next();
});

// ── Leitura por recurso ─────────────────────────────────────
// Cada tela (e o app de celular) pede só o que precisa. Sem papel clínico, notas e
// pontos fixos não saem. Sessões, pagamentos e notas vêm em páginas.

const clinico = (c: Context<Env>) => podeLerClinico(ctx(c).papel);

app.openapi(rota("get", "/configuracoes", { tag: "Configurações", resumo: "Configurações e relógio do servidor", resposta: configuracoesSchema }), async (c) =>
  c.json(await srv.lerConfiguracoes(db(c), agora(), ctx(c).consultorioId), 200),
);
app.openapi(rota("get", "/pacientes", { tag: "Pacientes", resumo: "Todos os pacientes, inclusive arquivados", resposta: z.array(pacienteSchema) }), async (c) => {
  const lista = await srv.listarPacientes(db(c));
  return c.json(clinico(c) ? lista : lista.map((p) => ({ ...p, pontosFixos: "" })), 200);
});
app.openapi(rota("get", "/contratos", { tag: "Contratos", resumo: "Contratos (grade fixa), vigentes e encerrados", resposta: z.array(contratoSchema) }), async (c) =>
  c.json(await srv.listarContratos(db(c)), 200),
);
app.openapi(
  rota("get", "/sessoes", {
    tag: "Sessões",
    resumo: "Sessões por início",
    query: paginacao.extend({ de: z.iso.datetime().optional(), ate: z.iso.datetime().optional() }),
    resposta: paginaDe(sessaoSchema),
  }),
  async (c) => {
    const filtro = c.req.valid("query");
    // Só na primeira página: as seguintes continuam a mesma lista.
    if (!filtro.cursor) await srv.garantirSessoes(db(c), agora());
    return c.json(await srv.paginaSessoes(db(c), filtro), 200);
  },
);
app.openapi(rota("get", "/pagamentos", { tag: "Pagamentos", resumo: "Pagamentos por data", query: paginacao, resposta: paginaDe(pagamentoSchema) }), async (c) =>
  c.json(await srv.paginaPagamentos(db(c), c.req.valid("query")), 200),
);
app.openapi(rota("get", "/notas", { tag: "Notas", resumo: "Notas por data de criação", query: paginacao, resposta: paginaDe(notaSchema) }), async (c) =>
  c.json(await srv.paginaNotas(db(c), c.req.valid("query")), 200),
);
app.openapi(rota("get", "/contas", { tag: "Configurações", resumo: "Contas que recebem pagamentos", resposta: z.array(contaSchema) }), async (c) =>
  c.json(await srv.listarContas(db(c)), 200),
);
app.openapi(rota("get", "/feriados", { tag: "Agenda", resumo: "Feriados e folgas", resposta: z.array(feriadoSchema) }), async (c) => c.json(await srv.listarFeriados(db(c)), 200));
app.openapi(rota("get", "/lancamentos", { tag: "Finanças", resumo: "Lançamentos manuais", resposta: z.array(lancamentoSchema) }), async (c) =>
  c.json(await srv.listarLancamentos(db(c)), 200),
);
app.openapi(rota("get", "/compromissos", { tag: "Agenda", resumo: "Compromissos e bloqueios", resposta: z.array(compromissoSchema) }), async (c) =>
  c.json(await srv.listarCompromissos(db(c)), 200),
);
app.openapi(rota("get", "/cotacoes", { tag: "Finanças", resumo: "Cotações registradas", resposta: z.array(cotacaoSchema) }), async (c) => c.json(await srv.listarCotacoes(db(c)), 200));

app.openapi(rota("get", "/sessao", { tag: "Conta", resumo: "Quem está usando, em qual consultório e com que papel", resposta: sessaoUsuarioSchema }), async (c) =>
  c.json(await srv.sessaoDoUsuario(db(c), ctx(c)), 200),
);

app.openapi(rota("post", "/dados-ficticios", { tag: "Configurações", resumo: "Carrega dados fictícios (só num banco vazio)", resposta: feitoSchema }), async (c) => {
  await carregarFicticio(db(c));
  return c.json(feito, 200);
});

// ── Consultório ──────────────────────────────────────────────

app.openapi(
  rota("get", "/consultorio", {
    tag: "Consultório",
    resumo: "Tudo de uma vez, sem paginação. Use as leituras por recurso",
    obsoleta: true,
    resposta: configuracoesSchema.extend({
      pacientes: z.array(pacienteSchema),
      contratos: z.array(contratoSchema),
      sessoes: z.array(sessaoSchema),
      pagamentos: z.array(pagamentoSchema),
      contas: z.array(contaSchema),
      feriados: z.array(feriadoSchema),
      notas: z.array(notaSchema),
      lancamentos: z.array(lancamentoSchema),
      compromissos: z.array(compromissoSchema),
      cotacoes: z.array(cotacaoSchema),
    }),
  }),
  async (c) => {
    await srv.garantirSessoes(db(c), agora());
    const pacote = await srv.carregarConsultorio(db(c), agora(), ctx(c).consultorioId);
    // Sem papel clínico, o pacote vai sem notas e sem pontos fixos.
    return c.json(clinico(c) ? pacote : { ...pacote, notas: [], pacientes: pacote.pacientes.map((p) => ({ ...p, pontosFixos: "" })) }, 200);
  },
);

const criadoSchema = comCampos({ id: z.string() });

app.openapi(rotaComCorpo("patch", "/sessoes/{id}", { tag: "Sessões", resumo: "Muda estado, horário, duração ou marca como paga", params: comId, corpo: sessaoPatchSchema, resposta: feitoSchema }), async (c) => {
  await srv.atualizarSessao(db(c), c.req.valid("param").id, c.req.valid("json"), agora(), ctx(c).usuarioId);
  return c.json(feito, 200);
});
app.openapi(
  rotaComCorpo("post", "/sessoes/{id}/seguintes", {
    tag: "Sessões",
    resumo: "Muda a grade fixa a partir desta sessão",
    params: comId,
    corpo: sessaoSeguintesSchema,
    resposta: comCampos({ mantidas: z.number().int().openapi({ description: "Sessões que ficaram como estavam" }) }),
  }),
  async (c) => c.json({ ...feito, ...(await srv.alterarDaquiEmDiante(db(c), c.req.valid("param").id, c.req.valid("json"), agora())) }, 200),
);
app.openapi(rotaComCorpo("post", "/sessoes", { tag: "Sessões", resumo: "Cria uma sessão avulsa", corpo: sessaoAvulsaSchema, resposta: criadoSchema }), async (c) =>
  c.json({ ...feito, id: await srv.criarSessaoAvulsa(db(c), c.req.valid("json"), ctx(c).usuarioId) }, 200),
);

app.openapi(
  rotaComCorpo("post", "/sessoes/varias", {
    tag: "Sessões",
    resumo: "Cria várias sessões avulsas do mesmo paciente",
    corpo: sessoesAvulsasSchema,
    resposta: comCampos({ ids: z.array(z.string()) }),
  }),
  async (c) => c.json({ ...feito, ids: await srv.criarSessoesAvulsas(db(c), c.req.valid("json"), ctx(c).usuarioId) }, 200),
);
app.openapi(
  rotaComCorpo("post", "/sessoes/excluir", { tag: "Sessões", resumo: "Exclui sessões avulsas sem nota nem pagamento", corpo: sessoesExclusaoSchema, resposta: feitoSchema }),
  async (c) => {
    await srv.excluirSessoesAvulsas(db(c), c.req.valid("json").ids);
    return c.json(feito, 200);
  },
);

app.openapi(rotaComCorpo("post", "/pacientes", { tag: "Pacientes", resumo: "Cadastra um paciente", corpo: pacienteEntradaSchema, resposta: criadoSchema }), async (c) =>
  c.json({ ...feito, id: await srv.criarPaciente(db(c), c.req.valid("json"), ctx(c).usuarioId) }, 200),
);
app.openapi(rotaComCorpo("patch", "/pacientes/{id}", { tag: "Pacientes", resumo: "Altera o cadastro", params: comId, corpo: pacienteEntradaSchema.partial(), resposta: feitoSchema }), async (c) => {
  await srv.atualizarPaciente(db(c), c.req.valid("param").id, c.req.valid("json"), agora(), ctx(c).usuarioId);
  return c.json(feito, 200);
});
app.openapi(rota("post", "/pacientes/{id}/arquivar", { tag: "Pacientes", resumo: "Arquiva (o prontuário fica guardado)", params: comId, resposta: feitoSchema }), async (c) => {
  await srv.arquivarPaciente(db(c), c.req.valid("param").id, agora());
  return c.json(feito, 200);
});
app.openapi(rota("post", "/pacientes/{id}/desarquivar", { tag: "Pacientes", resumo: "Desarquiva", params: comId, resposta: feitoSchema }), async (c) => {
  await srv.desarquivarPaciente(db(c), c.req.valid("param").id);
  return c.json(feito, 200);
});
app.openapi(rota("delete", "/pacientes/{id}", { tag: "Pacientes", resumo: "Exclui o paciente e tudo dele, sem volta", params: comId, resposta: feitoSchema }), async (c) => {
  await srv.excluirPaciente(db(c), c.req.valid("param").id);
  return c.json(feito, 200);
});

app.openapi(
  rotaComCorpo("post", "/pacientes/{id}/contratos", { tag: "Contratos", resumo: "Novo contrato; o vigente termina na véspera", params: comId, corpo: contratoEntradaSchema, resposta: criadoSchema }),
  async (c) => c.json({ ...feito, id: await srv.salvarContrato(db(c), c.req.valid("param").id, c.req.valid("json"), agora()) }, 200),
);
app.openapi(rotaComCorpo("post", "/contratos/{id}/encerrar", { tag: "Contratos", resumo: "Encerra o contrato numa data", params: comId, corpo: z.object({ ate: z.iso.date() }), resposta: feitoSchema }), async (c) => {
  await srv.encerrarContrato(db(c), c.req.valid("param").id, c.req.valid("json").ate);
  return c.json(feito, 200);
});

app.openapi(rotaComCorpo("post", "/pagamentos", { tag: "Pagamentos", resumo: "Registra um pagamento", corpo: pagamentoEntradaSchema, resposta: criadoSchema }), async (c) =>
  c.json({ ...feito, id: await srv.registrarPagamento(db(c), c.req.valid("json"), ctx(c).usuarioId) }, 200),
);
app.openapi(rotaComCorpo("put", "/pagamentos/{id}/recibo", { tag: "Pagamentos", resumo: "Marca ou desmarca o recibo", params: comId, corpo: reciboEntradaSchema, resposta: feitoSchema }), async (c) => {
  await srv.marcarRecibo(db(c), c.req.valid("param").id, c.req.valid("json"), ctx(c).usuarioId);
  return c.json(feito, 200);
});
app.openapi(rota("delete", "/pagamentos/{id}", { tag: "Pagamentos", resumo: "Exclui um pagamento", params: comId, resposta: feitoSchema }), async (c) => {
  await srv.excluirPagamento(db(c), c.req.valid("param").id);
  return c.json(feito, 200);
});

app.openapi(rotaComCorpo("post", "/feriados", { tag: "Agenda", resumo: "Adiciona um feriado ou folga", corpo: feriadoEntradaSchema, resposta: feitoSchema }), async (c) => {
  await srv.adicionarFeriado(db(c), c.req.valid("json"));
  return c.json(feito, 200);
});
app.openapi(rota("delete", "/feriados/{data}", { tag: "Agenda", resumo: "Remove um feriado", params: z.object({ data: z.iso.date() }), resposta: feitoSchema }), async (c) => {
  await srv.removerFeriado(db(c), c.req.valid("param").data, agora());
  return c.json(feito, 200);
});

// ── Notas e busca ────────────────────────────────────────────

const versaoSchema = z.iso.datetime().openapi({ description: "Envie como `versao` na próxima alteração" });
app.openapi(rotaComCorpo("post", "/notas", { tag: "Notas", resumo: "Cria uma nota", corpo: notaEntradaSchema, resposta: comCampos({ id: z.string(), atualizadoEm: versaoSchema }) }), async (c) => {
  const id = await srv.criarNota(db(c), c.req.valid("json"), ctx(c).usuarioId);
  return c.json({ ...feito, id, atualizadoEm: await srv.versaoDaNota(db(c), id) }, 200);
});
app.openapi(
  rotaComCorpo("patch", "/notas/{id}", { tag: "Notas", resumo: "Altera uma nota; 409 se mudou em outro lugar", params: comId, corpo: notaPatchSchema, resposta: comCampos({ atualizadoEm: versaoSchema }) }),
  async (c) => c.json({ ...feito, atualizadoEm: await srv.atualizarNota(db(c), c.req.valid("param").id, c.req.valid("json"), ctx(c).usuarioId) }, 200),
);
app.openapi(rota("delete", "/notas/{id}", { tag: "Notas", resumo: "Exclui uma nota", params: comId, resposta: feitoSchema }), async (c) => {
  await srv.excluirNota(db(c), c.req.valid("param").id);
  return c.json(feito, 200);
});
app.openapi(pdf("/pacientes/{id}/prontuario.pdf", "Pacientes", "Prontuário em PDF"), async (c) => {
  const { id } = c.req.valid("param");
  await srv.registrarAcesso(db(c), ctx(c), "exportou_prontuario", id, agora());
  const bytes = await gerarProntuario(db(c), id, { pessoais: c.req.valid("query").pessoais === "1", agora: agora() });
  return c.body(bytes as Uint8Array<ArrayBuffer>, 200, {
    "Content-Type": "application/pdf",
    "Content-Disposition": `attachment; filename="prontuario-${id}.pdf"`,
  });
});
app.openapi(rota("get", "/busca", { tag: "Notas", resumo: "Busca em notas e pontos fixos", query: z.object({ q: z.string().default("") }), resposta: z.array(resultadoBuscaSchema) }), async (c) => {
  const { q } = c.req.valid("query");
  // O termo buscado NÃO é registrado: só que houve uma busca.
  if (q.trim().length >= 2) await srv.registrarAcesso(db(c), ctx(c), "buscou", null, agora());
  return c.json(await srv.buscar(db(c), q), 200);
});

// ── Registro de acesso ───────────────────────────────────────

/** A tela avisa que abriu a ficha (as listas vêm inteiras, então a leitura não diz qual ficha foi). */
app.openapi(
  rotaComCorpo("post", "/acessos", { tag: "Conta", resumo: "Anota que a ficha foi aberta", corpo: z.object({ acao: z.literal("abriu_ficha"), pacienteId: z.string().min(1) }), resposta: feitoSchema }),
  async (c) => {
    exigirClinico(c);
    await srv.registrarAcesso(db(c), ctx(c), "abriu_ficha", c.req.valid("json").pacienteId, agora());
    return c.json(feito, 200);
  },
);
app.openapi(rota("get", "/acessos", { tag: "Conta", resumo: "Últimos acessos (só o dono)", resposta: z.array(acessoSchema) }), async (c) => {
  return c.json(await srv.listarAcessos(db(c), ctx(c).consultorioId), 200);
});

// ── Pessoas e convites (só o dono) ───────────────────────────

app.openapi(rota("get", "/membros", { tag: "Conta", resumo: "Quem faz parte do consultório", resposta: z.array(membroSchema) }), async (c) => c.json(await acesso.listarMembros(db(c), ctx(c)), 200));
app.openapi(rota("delete", "/membros/{id}", { tag: "Conta", resumo: "Tira alguém do consultório", params: comId, resposta: feitoSchema }), async (c) => {
  await acesso.removerMembro(db(c), ctx(c), c.req.valid("param").id);
  return c.json(feito, 200);
});
app.openapi(rota("get", "/convites", { tag: "Conta", resumo: "Convites que ainda valem", resposta: z.array(conviteSchema) }), async (c) => c.json(await acesso.listarConvites(db(c)), 200));
app.openapi(
  rotaComCorpo("post", "/convites", {
    tag: "Conta",
    resumo: "Convida alguém. O `token` do link só aparece nesta resposta",
    corpo: conviteEntradaSchema,
    resposta: comCampos({ id: z.string(), token: z.string(), expiraEm: z.iso.datetime() }),
  }),
  async (c) => c.json({ ...feito, ...(await acesso.criarConvite(db(c), c.req.valid("json"), ctx(c).usuarioId)) }, 200),
);
app.openapi(rota("delete", "/convites/{id}", { tag: "Conta", resumo: "Cancela um convite", params: comId, resposta: feitoSchema }), async (c) => {
  await acesso.cancelarConvite(db(c), c.req.valid("param").id);
  return c.json(feito, 200);
});

// ── Preferências de quem está usando ─────────────────────────

app.openapi(rota("get", "/preferencias", { tag: "Conta", resumo: "Aparência e fusos salvos", resposta: preferenciasParciaisSchema }), async (c) => c.json(await acesso.lerPreferencias(db(c), ctx(c).usuarioId), 200));
app.openapi(rotaComCorpo("patch", "/preferencias", { tag: "Conta", resumo: "Salva só os campos enviados", corpo: preferenciasParciaisSchema, resposta: feitoSchema }), async (c) => {
  await acesso.salvarPreferencias(db(c), ctx(c).usuarioId, c.req.valid("json"));
  return c.json(feito, 200);
});

// ── Configurações ────────────────────────────────────────────

app.openapi(rotaComCorpo("put", "/configuracoes/moedas", { tag: "Configurações", resumo: "Moedas em uso (BRL sempre)", corpo: z.object({ moedas: z.array(moedaSchema) }), resposta: feitoSchema }), async (c) => {
  await srv.definirMoedas(db(c), c.req.valid("json").moedas, ctx(c).consultorioId);
  return c.json(feito, 200);
});
app.openapi(rotaComCorpo("put", "/configuracoes/horario-atendimento", { tag: "Configurações", resumo: "Horário de atendimento", corpo: horarioAtendimentoSchema, resposta: feitoSchema }), async (c) => {
  await srv.definirHorarioAtendimento(db(c), c.req.valid("json"), ctx(c).consultorioId);
  return c.json(feito, 200);
});
app.openapi(rotaComCorpo("put", "/configuracoes/mensagens", { tag: "Configurações", resumo: "Chave Pix e modelos de mensagem", corpo: mensagensSchema, resposta: feitoSchema }), async (c) => {
  await srv.definirMensagens(db(c), c.req.valid("json"), ctx(c).consultorioId);
  return c.json(feito, 200);
});
const contaEntradaSchema = z.object({
  nome: z.string().trim().min(1, "Dê um nome à conta"),
  instituicao: z.string().trim().min(1, "Informe a instituição"),
  pais: z.string().length(2),
  moeda: moedaSchema,
  tipo: z.enum(TIPOS_CONTA),
});
app.openapi(rotaComCorpo("post", "/contas", { tag: "Configurações", resumo: "Cadastra uma conta", corpo: contaEntradaSchema, resposta: criadoSchema }), async (c) =>
  c.json({ ...feito, id: await srv.criarConta(db(c), c.req.valid("json")) }, 200),
);

// ── Cotações ────────────────────────────────────────────────

const cotacaoEntradaSchema = z.object({ data: z.iso.date(), moeda: z.enum(["USD", "EUR"]), taxa: z.number().int().positive("Cotação inválida") });
app.openapi(rotaComCorpo("post", "/cotacoes", { tag: "Finanças", resumo: "Cotação digitada (substitui a do Banco Central no dia)", corpo: cotacaoEntradaSchema, resposta: feitoSchema }), async (c) => {
  await srv.definirCotacao(db(c), c.req.valid("json"));
  return c.json(feito, 200);
});
app.openapi(
  rota("delete", "/cotacoes/{moeda}/{data}", { tag: "Finanças", resumo: "Exclui uma cotação", params: cotacaoEntradaSchema.pick({ moeda: true, data: true }), resposta: feitoSchema }),
  async (c) => {
    const { moeda, data } = c.req.valid("param");
    await srv.excluirCotacao(db(c), moeda, data);
    return c.json(feito, 200);
  },
);
/** Atualiza do Banco Central as moedas ligadas, desde o primeiro movimento (ou 1 ano). */
app.openapi(rota("post", "/cotacoes/atualizar", { tag: "Finanças", resumo: "Busca o PTAX no Banco Central", resposta: comCampos({ novas: z.number().int() }) }), async (c) => {
  const executar = c.get("executar");
  const hoje = srv.hojeCivil(agora());
  const umAno = `${Number(hoje.slice(0, 4)) - 1}${hoje.slice(4)}`;
  const buscas = await executar(async (db) => {
    const lista: { moeda: "USD" | "EUR"; desde: string }[] = [];
    for (const moeda of await srv.moedasAtivas(db, ctx(c).consultorioId)) {
      if (moeda !== "BRL") lista.push({ moeda, desde: (await srv.primeiraDataNaMoeda(db, moeda)) ?? umAno });
    }
    return lista;
  });
  let novas = 0;
  for (const { moeda, desde } of buscas) {
    const cotacoes = await srv.buscarPtax(moeda, desde < umAno ? desde : umAno, hoje);
    novas += await executar((db) => srv.gravarCotacoesBcb(db, cotacoes));
  }
  return c.json({ ...feito, novas }, 200);
});

// ── Finanças (lançamentos) ───────────────────────────────────

app.openapi(rotaComCorpo("post", "/lancamentos", { tag: "Finanças", resumo: "Cria um lançamento", corpo: lancamentoEntradaSchema, resposta: criadoSchema }), async (c) =>
  c.json({ ...feito, id: await srv.criarLancamento(db(c), c.req.valid("json")) }, 200),
);
app.openapi(rotaComCorpo("patch", "/lancamentos/{id}", { tag: "Finanças", resumo: "Altera um lançamento", params: comId, corpo: lancamentoPatchSchema, resposta: feitoSchema }), async (c) => {
  await srv.atualizarLancamento(db(c), c.req.valid("param").id, c.req.valid("json"));
  return c.json(feito, 200);
});
app.openapi(rota("delete", "/lancamentos/{id}", { tag: "Finanças", resumo: "Exclui um lançamento", params: comId, resposta: feitoSchema }), async (c) => {
  await srv.excluirLancamento(db(c), c.req.valid("param").id);
  return c.json(feito, 200);
});
const mesSchema = z.object({ mes: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Mês inválido") });
app.openapi(rotaComCorpo("post", "/lancamentos/fixos", { tag: "Finanças", resumo: "Lança os fixos do mês", corpo: mesSchema, resposta: comCampos({ criados: z.number().int() }) }), async (c) =>
  c.json({ ...feito, criados: await srv.lancarFixos(db(c), c.req.valid("json").mes) }, 200),
);

// ── Compromissos (agenda) ────────────────────────────────────

app.openapi(rotaComCorpo("post", "/compromissos", { tag: "Agenda", resumo: "Cria um compromisso ou bloqueio", corpo: compromissoEntradaSchema, resposta: criadoSchema }), async (c) =>
  c.json({ ...feito, id: await srv.criarCompromisso(db(c), c.req.valid("json")) }, 200),
);
app.openapi(
  rotaComCorpo("patch", "/compromissos/{id}", { tag: "Agenda", resumo: "Altera esta ocorrência, as seguintes ou todas", params: comId, corpo: compromissoAlteracaoSchema, resposta: criadoSchema }),
  async (c) => c.json({ ...feito, id: await srv.alterarCompromisso(db(c), c.req.valid("param").id, c.req.valid("json")) }, 200),
);
app.openapi(
  rotaComCorpo("post", "/compromissos/{id}/excluir", { tag: "Agenda", resumo: "Exclui esta ocorrência, as seguintes ou todas", params: comId, corpo: compromissoExclusaoSchema, resposta: feitoSchema }),
  async (c) => {
    await srv.excluirCompromisso(db(c), c.req.valid("param").id, c.req.valid("json"));
    return c.json(feito, 200);
  },
);

app.openapi(
  rotaComCorpo("post", "/compromissos/{id}/vincular", { tag: "Agenda", resumo: "Transforma esta ocorrência em sessão de um paciente", params: comId, corpo: compromissoVinculoSchema, resposta: criadoSchema }),
  async (c) => c.json({ ...feito, id: await srv.vincularCompromisso(db(c), c.req.valid("param").id, c.req.valid("json"), ctx(c).usuarioId) }, 200),
);

// ── Google Agenda (simulado na versão local) ────────────────

/** Adaptador do Google: simulado aqui; a 6.6 troca pelo da Calendar API. */
export const adaptadorGoogle = google.adaptadorSimulado();

const G = "Google Agenda";
app.openapi(rota("get", "/integracoes/google", { tag: G, resumo: "Estado da conexão", resposta: estadoIntegracaoSchema }), async (c) => c.json(await google.estadoIntegracao(db(c), ctx(c)), 200));
app.openapi(rota("get", "/integracoes/google/calendarios", { tag: G, resumo: "Agendas disponíveis", resposta: z.array(z.object({ id: z.string(), nome: z.string() })) }), (c) =>
  c.json(google.CALENDARIOS_SIMULADOS, 200),
);
app.openapi(rota("post", "/integracoes/google/conectar", { tag: G, resumo: "Conecta (simulado)", resposta: feitoSchema }), async (c) => {
  await google.conectar(db(c), ctx(c), agora());
  return c.json(feito, 200);
});
const googleConfigSchema = z.object({ tituloSessao: z.enum(TITULOS_SESSAO).optional(), calendarioId: z.string().min(1).optional() });
app.openapi(rotaComCorpo("put", "/integracoes/google", { tag: G, resumo: "Título das sessões e agenda de destino", corpo: googleConfigSchema, resposta: feitoSchema }), async (c) => {
  await google.configurar(db(c), ctx(c), c.req.valid("json"), agora());
  return c.json(feito, 200);
});
app.openapi(rota("post", "/integracoes/google/sincronizar", { tag: G, resumo: "Sincroniza agora", resposta: comCampos({ enviados: z.number().int(), falhas: z.number().int() }) }), async (c) =>
  c.json({ ...feito, ...(await google.processarFila(c.get("executar"), ctx(c), adaptadorGoogle, agora())) }, 200),
);
app.openapi(
  rotaComCorpo("post", "/integracoes/google/desconectar", {
    tag: G,
    resumo: "Desconecta e, se pedido, apaga os eventos criados",
    corpo: z.object({ apagarEventos: z.boolean().default(false) }),
    resposta: comCampos({ apagados: z.number().int() }),
  }),
  async (c) => c.json({ ...feito, ...(await google.desconectar(c.get("executar"), ctx(c), adaptadorGoogle, c.req.valid("json").apagarEventos)) }, 200),
);

// ── Backup cifrado ───────────────────────────────────────────

/** Senha própria do backup, porque o arquivo sai da máquina (ex.: Drive). */
const senhaBackupSchema = z.string().min(10, "A senha do backup precisa de pelo menos 10 caracteres");
const infoBackupSchema = z.object({
  pasta: z.string(),
  ultimo: z.string().nullable(),
  snapshots: z.array(
    z.object({
      arquivo: z.string(),
      tamanho: z.number().int(),
      erro: z.string().optional(),
      versaoEsquema: z.string().optional(),
      dispositivoId: z.string().optional(),
      criadoEm: z.string().optional(),
      sha256: z.string().optional(),
      bytes: z.number().int().optional(),
    }),
  ),
});

app.openapi(rota("get", "/backup", { tag: "Backup", resumo: "Último backup e arquivos da pasta", query: z.object({ pasta: z.string().optional() }), resposta: infoBackupSchema }), async (c) => {
  const info = await backup.infoBackup(c.get("dono"));
  const pasta = c.req.valid("query").pasta || info.pasta;
  return c.json({ ...info, pasta, snapshots: pasta ? backup.listar(pasta) : [] }, 200);
});
app.openapi(
  rotaComCorpo("post", "/backup/exportar", {
    tag: "Backup",
    resumo: "Grava um .cofre na pasta",
    corpo: z.object({ pasta: z.string().min(1, "Escolha a pasta"), senha: senhaBackupSchema }),
    resposta: comCampos({ arquivo: z.string() }),
  }),
  async (c) => {
    const e = c.req.valid("json");
    return c.json({ ...feito, ...(await backup.exportar(c.get("dono"), e.pasta, e.senha)) }, 200);
  },
);
app.openapi(
  rotaComCorpo("post", "/backup/importar", {
    tag: "Backup",
    resumo: "Troca o banco inteiro pelo do backup",
    corpo: z.object({ pasta: z.string().min(1), arquivo: z.string().min(1), senha: z.string().min(1, "Digite a senha do backup") }),
    resposta: comCampos({ copiaAnterior: z.string().openapi({ description: "Cópia do banco de antes" }) }),
  }),
  async (c) => {
    const e = c.req.valid("json");
    const novo = backup.lerCofreDaPasta(e.pasta, e.arquivo, e.senha);
    return c.json({ ...feito, copiaAnterior: await backup.substituirTudo(c.get("dono"), novo) }, 200);
  },
);
