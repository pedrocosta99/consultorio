import path from "node:path";
import { serve } from "@hono/node-server";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono } from "hono";
import { cabecalhosSeguros } from "./infra/cabecalhos";
import { ambienteDeTeste, lerConfig, lerLogin } from "./infra/config";
import { log } from "./infra/log";
import { adaptadorGoogle, app } from "./app";
import { processarFila, type Executor } from "./agendaGoogle";
import { noConsultorio } from "./db/conexao";
import { integracoesGoogle } from "./db/schema";
import { bancoAtual } from "./estado";
import { agora } from "./infra/relogio";

// SIGILO: fora do container, só loopback (lerConfig recusa outro HOST).
const config = lerConfig();

/** A API em /api; com CONSULTORIO_WEB, também o web compilado (SPA: rotas desconhecidas → index.html). */
const raiz = new Hono();
raiz.use("*", cabecalhosSeguros(lerLogin()));
raiz.route("/", app);
if (config.web) {
  raiz.use("/*", serveStatic({ root: path.relative(process.cwd(), config.web) }));
  raiz.get("*", serveStatic({ path: path.relative(process.cwd(), path.join(config.web, "index.html")) }));
}

serve({ fetch: raiz.fetch, hostname: config.host, port: config.porta }, (info) => {
  log("info", "api_no_ar", { endereco: info.address, porta: info.port, web: !!config.web, container: config.container });
});

// Worker da fila do Google Agenda: a cada 15 s, se houver agenda conectada. Na nuvem,
// quem faz isso é o Cloud Tasks. Na versão de teste não há agenda conectada, e a consulta
// impediria o banco de dormir.
if (!ambienteDeTeste()) setInterval(async () => {
  try {
    const { db } = await bancoAtual();
    // Uma passada por conexão, sempre dentro do consultório dela.
    const conexoes = await db.select({ consultorioId: integracoesGoogle.consultorioId, usuarioId: integracoesGoogle.usuarioId }).from(integracoesGoogle);
    for (const { consultorioId, usuarioId } of conexoes) {
      const executar: Executor = (fn) => noConsultorio(db, consultorioId, fn);
      await processarFila(executar, { consultorioId, usuarioId, papel: "dono" }, adaptadorGoogle, agora());
    }
  } catch {
    // banco fora do ar: tenta na próxima
  }
}, 15_000).unref();
