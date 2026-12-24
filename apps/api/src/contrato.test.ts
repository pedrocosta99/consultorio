import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import * as s from "@consultorio/shared";

process.env.DATABASE_URL = "pglite:memoria";
process.env.CONSULTORIO_AGORA = "2026-11-04T17:30:00.000Z";
const { app } = await import("./app");
const { bancoAtual, fecharBanco } = await import("./estado");
const { documentoOpenApi } = await import("./contrato");

const chamar = (rota: string, init: RequestInit = {}) =>
  app.request(`/api${rota}`, { ...init, headers: { host: "127.0.0.1:8787", "x-consultorio": "1", "content-type": "application/json" } });
const ler = async (rota: string): Promise<any> => {
  const r = await chamar(rota);
  expect(r.status, rota).toBe(200);
  return r.json();
};

beforeAll(async () => {
  await bancoAtual();
  expect((await chamar("/dados-ficticios", { method: "POST" })).status).toBe(200);
  await ler("/busca?q=sonho"); // para haver um registro de acesso
});
afterAll(() => fecharBanco());

describe("contrato (OpenAPI)", () => {
  it("docs/openapi.json está em dia (se falhar: pnpm openapi)", () => {
    const arquivo = path.resolve(import.meta.dirname, "../../../docs/openapi.json");
    expect(JSON.parse(fs.readFileSync(arquivo, "utf8"))).toEqual(JSON.parse(JSON.stringify(documentoOpenApi(app))));
  });

  it("toda rota da API está no contrato", async () => {
    const doc = await ler("/openapi.json");
    const noContrato = Object.entries(doc.paths).flatMap(([c, ms]) => Object.keys(ms as object).map((m) => `${m} ${c}`));
    const fora = ["get /api/health", "get /api/pronto", "get /api/openapi.json"];
    const registradas = new Set(app.routes.filter((r) => r.method !== "ALL").map((r) => `${r.method.toLowerCase()} ${r.path.replace(/:([^/]+)/g, "{$1}")}`));
    expect([...registradas].filter((r) => !fora.includes(r)).sort()).toEqual(noContrato.sort());
  });

  // Estrito: campo a mais também falha (é por aí que um dado interno vazaria).
  const pagina = (item: z.ZodObject) => z.strictObject({ itens: z.array(item.strict()), proximo: z.string().nullable() });
  it.each<[string, z.ZodType]>([
    ["/configuracoes", s.configuracoesSchema.strict()],
    ["/pacientes", z.array(s.pacienteSchema.strict()).min(1)],
    ["/contratos", z.array(s.contratoSchema.strict()).min(1)],
    ["/sessoes", pagina(s.sessaoSchema)],
    ["/pagamentos", pagina(s.pagamentoSchema)],
    ["/notas", pagina(s.notaSchema)],
    ["/contas", z.array(s.contaSchema.strict()).min(1)],
    ["/feriados", z.array(s.feriadoSchema.strict())],
    ["/lancamentos", z.array(s.lancamentoSchema.strict()).min(1)],
    ["/compromissos", z.array(s.compromissoSchema.strict()).min(1)],
    ["/cotacoes", z.array(s.cotacaoSchema.strict()).min(1)],
    ["/sessao", s.sessaoUsuarioSchema.strict()],
    ["/acessos", z.array(s.acessoSchema.strict()).min(1)],
    ["/busca?q=sonho", z.array(s.resultadoBuscaSchema.strict()).min(1)],
    ["/integracoes/google", s.estadoIntegracaoSchema.strict()],
  ])("GET %s responde o que o contrato diz", async (rota, schema) => {
    const r = schema.safeParse(await ler(rota));
    expect(r.error?.issues ?? []).toEqual([]);
  });

  it("corpo que não é JSON, ausente ou inválido volta 400 em português", async () => {
    const enviar = async (body?: string) => {
      const r = await chamar("/feriados", { method: "POST", body });
      return [r.status, ((await r.json()) as { erro: string }).erro];
    };
    expect(await enviar("{oi")).toEqual([400, "JSON inválido"]);
    expect((await enviar())[0]).toBe(400);
    expect(await enviar(JSON.stringify({ data: "2026-13-40", descricao: "x" }))).toEqual([400, "Data inválida"]);
  });
});

describe("paginação", () => {
  const juntar = async (rota: string, limite: number) => {
    const ids: string[] = [];
    let cursor: string | null = null;
    do {
      const p: s.Pagina<{ id: string }> = await ler(`${rota}${rota.includes("?") ? "&" : "?"}limite=${limite}${cursor ? `&cursor=${cursor}` : ""}`);
      expect(p.itens.length).toBeLessThanOrEqual(limite);
      ids.push(...p.itens.map((i) => i.id));
      cursor = p.proximo;
    } while (cursor);
    return ids;
  };

  it.each(["sessoes", "pagamentos", "notas"] as const)("%s: as páginas somam a lista inteira, na ordem e sem repetir", async (nome) => {
    const inteira = (await ler("/consultorio"))[nome].map((i: { id: string }) => i.id);
    expect(inteira.length).toBeGreaterThan(20);
    expect(await juntar(`/${nome}`, 7)).toEqual(inteira);
    expect(await juntar(`/${nome}`, inteira.length)).toEqual(inteira); // última página cheia: sem próxima vazia
  });

  it("os campos calculados valem dentro da página", async () => {
    const pacote = await ler("/consultorio");
    const p = await ler("/sessoes?limite=50");
    expect(p.itens).toEqual(pacote.sessoes.slice(0, 50));
    expect((await ler("/pagamentos?limite=50")).itens.map((x: any) => x.sessaoIds.length)).toEqual(pacote.pagamentos.slice(0, 50).map((x: any) => x.sessaoIds.length));
  });

  it("filtra por paciente; excluir um item entre as páginas não pula os outros", async () => {
    const notas = (await ler("/consultorio")).notas.filter((n: any) => n.pacienteId === "p07").map((n: any) => n.id);
    expect(await juntar("/notas?pacienteId=p07", 1)).toEqual(notas);
    const p1 = await ler("/notas?limite=3");
    const todas = (await ler("/consultorio")).notas.map((n: any) => n.id);
    expect((await chamar(`/notas/${p1.itens[2].id}`, { method: "DELETE" })).status).toBe(200);
    expect((await ler(`/notas?limite=3&cursor=${p1.proximo}`)).itens.map((n: any) => n.id)).toEqual(todas.slice(3, 6));
  });

  it("cursor ou limite inválido volta 400", async () => {
    for (const q of ["cursor=lixo", `cursor=${Buffer.from('["x","y"]').toString("base64url")}`, "limite=0", "limite=5000"]) {
      expect((await chamar(`/sessoes?${q}`)).status, q).toBe(400);
    }
  });
});
