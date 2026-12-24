import { Hono, type Context } from "hono";
import { z, ZodError } from "zod";
import {
  compromissoAlteracaoSchema,
  compromissoEntradaSchema,
  compromissoExclusaoSchema,
  contratoEntradaSchema,
  horarioAtendimentoSchema,
  feriadoEntradaSchema,
  lancamentoEntradaSchema,
  lancamentoPatchSchema,
  mensagensSchema,
  MOEDA_PRINCIPAL,
  MOEDAS,
  notaEntradaSchema,
  notaPatchSchema,
  pacienteEntradaSchema,
  pagamentoEntradaSchema,
  reciboEntradaSchema,
  sessaoAvulsaSchema,
  sessaoPatchSchema,
  sessaoSeguintesSchema,
  TIPOS_CONTA,
  TITULOS_SESSAO,
  podeLerClinico,
  type Contexto,
} from "@consultorio/shared";
import { sql } from "drizzle-orm";
import { noConsultorio, type Db } from "./db/conexao";
import { bancoAtual, carregarFicticio } from "./estado";
import { agora } from "./infra/relogio";
import * as srv from "./servico";
import * as backup from "./backup";
import { gerarProntuario } from "./prontuario";
import * as google from "./agendaGoogle";
import { log } from "./infra/log";
import { randomUUID } from "node:crypto";
import { SenhaOuArquivoInvalido } from "./infra/cofre";

type Env = {
  Variables: {
    ctx: Contexto;
    /** Transação da requisição, já presa ao consultório. */
    db: Db;
    /** Só nas rotas de SEM_TRANSACAO: transações curtas no consultório e a conexão do dono (backup). */
    executar: google.Executor;
    dono: Db;
  };
};

export const app = new Hono<Env>().basePath("/api");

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
// 1) Host: só loopback (protege contra DNS rebinding).
// 2) Cabeçalho próprio em toda chamada: outro site não consegue enviá-lo sem
//    preflight de CORS, que esta API nunca autoriza.
app.use("*", async (c, next) => {
  const host = (c.req.header("host") ?? "").replace(/:\d+$/, "");
  if (host !== "127.0.0.1" && host !== "localhost") return c.json({ erro: "Host não permitido" }, 403);
  const livre = c.req.path === "/api/health" || c.req.path === "/api/pronto";
  if (!livre && c.req.header("x-consultorio") !== "1") return c.json({ erro: "Cabeçalho ausente" }, 403);
  c.header("Cache-Control", "no-store");
  await next();
});

app.onError((err, c) => {
  if (err instanceof ZodError) return c.json({ erro: err.issues[0]?.message ?? "Dados inválidos" }, 400);
  if (err instanceof srv.ErroDominio) return c.json({ erro: err.message }, err.status);
  if (err instanceof SenhaOuArquivoInvalido) return c.json({ erro: err.message }, 400);
  if (err instanceof SyntaxError) return c.json({ erro: "JSON inválido" }, 400);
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

// Daqui para baixo, todas as rotas usam o banco (aberto na primeira chamada).

/** Falam com o Google, o Banco Central ou o banco inteiro: abrem as próprias transações, com `executar`. */
const SEM_TRANSACAO = /^\/api\/(cotacoes\/atualizar|integracoes\/google\/(sincronizar|desconectar)|backup(\/.*)?)$/;
/** GETs que gravam: geram as sessões das próximas semanas. */
const GET_QUE_GRAVA = new Set(["/api/sessoes", "/api/consultorio"]);

/** Desfaz a transação de uma requisição que terminou em erro (a resposta já está pronta). */
class Desfazer extends Error {}

/**
 * Uma transação por requisição, presa ao consultório de quem chama (RLS). Se a rota falhar,
 * tudo o que ela gravou é desfeito.
 */
app.use("*", async (c, next) => {
  const { db: dono } = await bancoAtual();
  // Quem está usando e em qual consultório. Local: usuário fixo; com login (6.3), o token.
  const consultorioId = srv.CONSULTORIO_LOCAL;
  if (SEM_TRANSACAO.test(c.req.path)) {
    const executar: google.Executor = (fn) => noConsultorio(dono, consultorioId, fn);
    c.set("dono", dono);
    c.set("executar", executar);
    c.set("ctx", await executar(srv.contextoLocal));
    return next();
  }
  try {
    await noConsultorio(
      dono,
      consultorioId,
      async (tx) => {
        c.set("db", tx);
        c.set("ctx", await srv.contextoLocal(tx));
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
// pontos fixos não saem.

const clinico = (c: Context<Env>) => podeLerClinico(ctx(c).papel);
app.get("/configuracoes", async (c) => c.json(await srv.lerConfiguracoes(db(c), agora(), ctx(c).consultorioId)));
app.get("/pacientes", async (c) => {
  const lista = await srv.listarPacientes(db(c));
  return c.json(clinico(c) ? lista : lista.map((p) => ({ ...p, pontosFixos: "" })));
});
app.get("/contratos", async (c) => c.json(await srv.listarContratos(db(c))));
app.get("/sessoes", async (c) => {
  await srv.garantirSessoes(db(c), agora());
  const { de, ate } = z.object({ de: z.iso.datetime().optional(), ate: z.iso.datetime().optional() }).parse(c.req.query());
  return c.json(await srv.listarSessoes(db(c), { de, ate }));
});
app.get("/pagamentos", async (c) => c.json(await srv.listarPagamentos(db(c))));
app.get("/contas", async (c) => c.json(await srv.listarContas(db(c))));
app.get("/feriados", async (c) => c.json(await srv.listarFeriados(db(c))));
app.get("/notas", async (c) => c.json(clinico(c) ? await srv.listarNotas(db(c), c.req.query("pacienteId") || undefined) : []));
app.get("/lancamentos", async (c) => c.json(await srv.listarLancamentos(db(c))));
app.get("/compromissos", async (c) => c.json(await srv.listarCompromissos(db(c))));
app.get("/cotacoes", async (c) => c.json(await srv.listarCotacoes(db(c))));

/** Quem está usando, em qual consultório e com que papel. */
app.get("/sessao", async (c) => c.json(await srv.sessaoDoUsuario(db(c), ctx(c))));

app.post("/dados-ficticios", async (c) => {
  await carregarFicticio(db(c));
  return ok(c);
});
const ok = (c: Context, extra: object = {}) => c.json({ ok: true, ...extra });

// ── Consultório ──────────────────────────────────────────────

app.get("/consultorio", async (c) => {
  await srv.garantirSessoes(db(c), agora());
  const pacote = await srv.carregarConsultorio(db(c), agora(), ctx(c).consultorioId);
  // Sem papel clínico, o pacote vai sem notas e sem pontos fixos.
  if (!podeLerClinico(ctx(c).papel)) return c.json({ ...pacote, notas: [], pacientes: pacote.pacientes.map((p) => ({ ...p, pontosFixos: "" })) });
  return c.json(pacote);
});

app.patch("/sessoes/:id", async (c) => {
  await srv.atualizarSessao(db(c), c.req.param("id"), sessaoPatchSchema.parse(await c.req.json()), agora(), ctx(c).usuarioId);
  return ok(c);
});
app.post("/sessoes/:id/seguintes", async (c) =>
  ok(c, await srv.alterarDaquiEmDiante(db(c), c.req.param("id"), sessaoSeguintesSchema.parse(await c.req.json()), agora())),
);
app.post("/sessoes", async (c) => ok(c, { id: await srv.criarSessaoAvulsa(db(c), sessaoAvulsaSchema.parse(await c.req.json()), ctx(c).usuarioId) }));

app.post("/pacientes", async (c) => {
  const id = await srv.criarPaciente(db(c), pacienteEntradaSchema.parse(await c.req.json()), ctx(c).usuarioId);
  return ok(c, { id });
});
app.patch("/pacientes/:id", async (c) => {
  await srv.atualizarPaciente(db(c), c.req.param("id"), pacienteEntradaSchema.partial().parse(await c.req.json()), agora(), ctx(c).usuarioId);
  return ok(c);
});
app.post("/pacientes/:id/arquivar", async (c) => {
  await srv.arquivarPaciente(db(c), c.req.param("id"), agora());
  return ok(c);
});
app.post("/pacientes/:id/desarquivar", async (c) => {
  await srv.desarquivarPaciente(db(c), c.req.param("id"));
  return ok(c);
});
app.delete("/pacientes/:id", async (c) => {
  await srv.excluirPaciente(db(c), c.req.param("id"));
  return ok(c);
});

app.post("/pacientes/:id/contratos", async (c) => {
  const id = await srv.salvarContrato(db(c), c.req.param("id"), contratoEntradaSchema.parse(await c.req.json()), agora());
  return ok(c, { id });
});
app.post("/contratos/:id/encerrar", async (c) => {
  const { ate } = z.object({ ate: z.iso.date() }).parse(await c.req.json());
  await srv.encerrarContrato(db(c), c.req.param("id"), ate);
  return ok(c);
});

app.post("/pagamentos", async (c) => {
  const id = await srv.registrarPagamento(db(c), pagamentoEntradaSchema.parse(await c.req.json()), ctx(c).usuarioId);
  return ok(c, { id });
});
app.put("/pagamentos/:id/recibo", async (c) => {
  await srv.marcarRecibo(db(c), c.req.param("id"), reciboEntradaSchema.parse(await c.req.json()), ctx(c).usuarioId);
  return ok(c);
});
app.delete("/pagamentos/:id", async (c) => {
  await srv.excluirPagamento(db(c), c.req.param("id"));
  return ok(c);
});

app.post("/feriados", async (c) => {
  await srv.adicionarFeriado(db(c), feriadoEntradaSchema.parse(await c.req.json()));
  return ok(c);
});
app.delete("/feriados/:data", async (c) => {
  await srv.removerFeriado(db(c), z.iso.date().parse(c.req.param("data")), agora());
  return ok(c);
});

app.post("/notas", async (c) => {
  const id = await srv.criarNota(db(c), notaEntradaSchema.parse(await c.req.json()), ctx(c).usuarioId);
  return ok(c, { id, atualizadoEm: await srv.versaoDaNota(db(c), id) });
});
app.patch("/notas/:id", async (c) => {
  return ok(c, { atualizadoEm: await srv.atualizarNota(db(c), c.req.param("id"), notaPatchSchema.parse(await c.req.json()), ctx(c).usuarioId) });
});
app.delete("/notas/:id", async (c) => {
  await srv.excluirNota(db(c), c.req.param("id"));
  return ok(c);
});
app.get("/pacientes/:id/prontuario.pdf", async (c) => {
  await srv.registrarAcesso(db(c), ctx(c), "exportou_prontuario", c.req.param("id"), agora());
  const pdf = await gerarProntuario(db(c), c.req.param("id"), { pessoais: c.req.query("pessoais") === "1", agora: agora() });
  return c.body(pdf as Uint8Array<ArrayBuffer>, 200, {
    "Content-Type": "application/pdf",
    "Content-Disposition": `attachment; filename="prontuario-${c.req.param("id")}.pdf"`,
  });
});
app.get("/busca", async (c) => {
  const q = c.req.query("q") ?? "";
  // O termo buscado NÃO é registrado: só que houve uma busca.
  if (q.trim().length >= 2) await srv.registrarAcesso(db(c), ctx(c), "buscou", null, agora());
  return c.json(await srv.buscar(db(c), q));
});

// ── Registro de acesso ───────────────────────────────────────

/** A tela avisa que abriu a ficha (enquanto os dados vêm num pacote só; ver 6.1). */
app.post("/acessos", async (c) => {
  exigirClinico(c);
  const { pacienteId } = z.object({ acao: z.literal("abriu_ficha"), pacienteId: z.string().min(1) }).parse(await c.req.json());
  await srv.registrarAcesso(db(c), ctx(c), "abriu_ficha", pacienteId, agora());
  return ok(c);
});
app.get("/acessos", async (c) => {
  if (ctx(c).papel !== "dono") throw new srv.ErroDominio(403, "Só o dono vê o registro de acesso.");
  return c.json(await srv.listarAcessos(db(c), ctx(c).consultorioId));
});

app.put("/configuracoes/moedas", async (c) => {
  const { moedas } = z.object({ moedas: z.array(z.enum(MOEDAS)) }).parse(await c.req.json());
  await srv.definirMoedas(db(c), moedas, ctx(c).consultorioId);
  return ok(c);
});

// ── Cotações ────────────────────────────────────────────────

app.post("/cotacoes", async (c) => {
  const e = z
    .object({ data: z.iso.date(), moeda: z.enum(["USD", "EUR"]), taxa: z.number().int().positive("Cotação inválida") })
    .parse(await c.req.json());
  await srv.definirCotacao(db(c), e);
  return ok(c);
});
app.delete("/cotacoes/:moeda/:data", async (c) => {
  const moeda = z.enum(["USD", "EUR"]).parse(c.req.param("moeda"));
  await srv.excluirCotacao(db(c), moeda, z.iso.date().parse(c.req.param("data")));
  return ok(c);
});
/** Atualiza do Banco Central as moedas ligadas, desde o primeiro movimento (ou 1 ano). */
app.post("/cotacoes/atualizar", async (c) => {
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
  return ok(c, { novas });
});

app.put("/configuracoes/horario-atendimento", async (c) => {
  await srv.definirHorarioAtendimento(db(c), horarioAtendimentoSchema.parse(await c.req.json()), ctx(c).consultorioId);
  return ok(c);
});

app.put("/configuracoes/mensagens", async (c) => {
  await srv.definirMensagens(db(c), mensagensSchema.parse(await c.req.json()), ctx(c).consultorioId);
  return ok(c);
});

app.post("/contas", async (c) => {
  const e = z
    .object({
      nome: z.string().trim().min(1, "Dê um nome à conta"),
      instituicao: z.string().trim().min(1, "Informe a instituição"),
      pais: z.string().length(2),
      moeda: z.enum(MOEDAS),
      tipo: z.enum(TIPOS_CONTA),
    })
    .parse(await c.req.json());
  return ok(c, { id: await srv.criarConta(db(c), e) });
});

// ── Finanças (lançamentos) ───────────────────────────────────

app.post("/lancamentos", async (c) => ok(c, { id: await srv.criarLancamento(db(c), lancamentoEntradaSchema.parse(await c.req.json())) }));
app.patch("/lancamentos/:id", async (c) => {
  await srv.atualizarLancamento(db(c), c.req.param("id"), lancamentoPatchSchema.parse(await c.req.json()));
  return ok(c);
});
app.delete("/lancamentos/:id", async (c) => {
  await srv.excluirLancamento(db(c), c.req.param("id"));
  return ok(c);
});
app.post("/lancamentos/fixos", async (c) => {
  const { mes } = z.object({ mes: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Mês inválido") }).parse(await c.req.json());
  return ok(c, { criados: await srv.lancarFixos(db(c), mes) });
});

// ── Compromissos (agenda) ────────────────────────────────────

app.post("/compromissos", async (c) => ok(c, { id: await srv.criarCompromisso(db(c), compromissoEntradaSchema.parse(await c.req.json())) }));
app.patch("/compromissos/:id", async (c) =>
  ok(c, { id: await srv.alterarCompromisso(db(c), c.req.param("id"), compromissoAlteracaoSchema.parse(await c.req.json())) }),
);
app.post("/compromissos/:id/excluir", async (c) => {
  await srv.excluirCompromisso(db(c), c.req.param("id"), compromissoExclusaoSchema.parse(await c.req.json()));
  return ok(c);
});

// ── Google Agenda (simulado na versão local) ────────────────

/** Adaptador do Google: simulado aqui; a 6.6 troca pelo da Calendar API. */
export const adaptadorGoogle = google.adaptadorSimulado();

app.get("/integracoes/google", async (c) => c.json(await google.estadoIntegracao(db(c), ctx(c))));
app.get("/integracoes/google/calendarios", (c) => c.json(google.CALENDARIOS_SIMULADOS));
app.post("/integracoes/google/conectar", async (c) => {
  await google.conectar(db(c), ctx(c), agora());
  return ok(c);
});
app.put("/integracoes/google", async (c) => {
  const e = z.object({ tituloSessao: z.enum(TITULOS_SESSAO).optional(), calendarioId: z.string().min(1).optional() }).parse(await c.req.json());
  await google.configurar(db(c), ctx(c), e, agora());
  return ok(c);
});
app.post("/integracoes/google/sincronizar", async (c) => ok(c, await google.processarFila(c.get("executar"), ctx(c), adaptadorGoogle, agora())));
app.post("/integracoes/google/desconectar", async (c) => {
  const { apagarEventos } = z.object({ apagarEventos: z.boolean().default(false) }).parse(await c.req.json());
  return ok(c, await google.desconectar(c.get("executar"), ctx(c), adaptadorGoogle, apagarEventos));
});

// ── Backup cifrado ───────────────────────────────────────────

/** Senha do backup: separada do PIN, porque o arquivo sai da máquina (ex.: Drive). */
const senhaBackupSchema = z.string().min(10, "A senha do backup precisa de pelo menos 10 caracteres");

app.get("/backup", async (c) => {
  const info = await backup.infoBackup(c.get("dono"));
  const pasta = c.req.query("pasta") || info.pasta;
  return c.json({ ...info, pasta, snapshots: pasta ? backup.listar(pasta) : [] });
});

app.post("/backup/exportar", async (c) => {
  const e = z.object({ pasta: z.string().min(1, "Escolha a pasta"), senha: senhaBackupSchema }).parse(await c.req.json());
  return ok(c, await backup.exportar(c.get("dono"), e.pasta, e.senha));
});

app.post("/backup/importar", async (c) => {
  const e = z
    .object({ pasta: z.string().min(1), arquivo: z.string().min(1), senha: z.string().min(1, "Digite a senha do backup") })
    .parse(await c.req.json());
  const novo = backup.lerCofreDaPasta(e.pasta, e.arquivo, e.senha);
  return ok(c, { copiaAnterior: await backup.substituirTudo(c.get("dono"), novo) });
});
