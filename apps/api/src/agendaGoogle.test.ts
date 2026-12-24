import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { dinheiro, type EventoGoogle } from "@consultorio/shared";
import type { Db } from "./db/conexao";
import { bancoDeTeste, limparBanco } from "./db/teste";
import { contextoLocal, criarConta, criarPaciente, criarCompromisso, excluirCompromisso, salvarContrato, atualizarPaciente, atualizarSessao, criarSessaoAvulsa } from "./servico";
import { conectar, desconectar, estadoIntegracao, processarFila, type AdaptadorGoogle, type Executor } from "./agendaGoogle";

const AGORA = new Date("2026-11-04T17:30:00Z");
let db: Db;
let pid: string;
const executar: Executor = (fn) => fn(db);

/** Adaptador que guarda os eventos em memória, como se fosse o Google. */
function googleFalso() {
  const eventos = new Map<string, EventoGoogle>();
  let n = 0;
  const a: AdaptadorGoogle = {
    criar: async (_cal, e) => {
      const id = `ev${++n}`;
      eventos.set(id, e);
      return { id, etag: "1" };
    },
    atualizar: async (_cal, id, e) => {
      eventos.set(id, e);
      return { etag: "2" };
    },
    apagar: async (_cal, id) => {
      eventos.delete(id);
    },
  };
  return { a, eventos };
}

beforeAll(async () => {
  db = await bancoDeTeste();
});

beforeEach(async () => {
  await limparBanco(db);
  await criarConta(db, { nome: "Conta", instituicao: "Banco", pais: "BR", moeda: "BRL", tipo: "corrente" });
  pid = await criarPaciente(db, { nome: "Paciente Teste", apelido: "P.T.", origem: "particular", modalidade: "online", status: "ativo", inicioEm: "2026-11-01", fuso: "America/Sao_Paulo" });
  await salvarContrato(db, pid, { diasSemana: [4], horario: "08:00", duracaoMin: 50, valor: dinheiro(25000), cobranca: "sessao", vigenteDe: "2026-11-01" }, AGORA);
});

describe("Google Agenda (simulado)", () => {
  it("sem agenda conectada, nada entra na fila", async () => {
    const ctx = await contextoLocal(db);
    expect(await estadoIntegracao(db, ctx)).toEqual({ conectada: false });
    expect(await processarFila(executar, ctx, googleFalso().a, AGORA)).toEqual({ enviados: 0, falhas: 0 });
  });

  it("excluir compromisso apaga o evento; desconectar pode apagar o resto", async () => {
    const ctx = await contextoLocal(db);
    const g = googleFalso();
    await conectar(db, ctx, AGORA);
    const c = await criarCompromisso(db, { tipo: "bloqueio", titulo: "Dentista", inicio: "2026-11-05T13:00:00.000Z", duracaoMin: 60, recorrencia: null });
    await processarFila(executar, ctx, g.a, AGORA);
    const antes = g.eventos.size;
    await excluirCompromisso(db, c, { alcance: "todos", data: "2026-11-05" });
    await processarFila(executar, ctx, g.a, AGORA);
    expect(g.eventos.size).toBe(antes - 1);
    expect(await desconectar(executar, ctx, g.a, true)).toEqual({ apagados: antes - 1 });
    expect(g.eventos.size).toBe(0);
    expect(await estadoIntegracao(db, ctx)).toEqual({ conectada: false });
  });

  it("falha no Google deixa o item na fila com o erro anotado", async () => {
    const ctx = await contextoLocal(db);
    await conectar(db, ctx, AGORA);
    const quebrado: AdaptadorGoogle = { ...googleFalso().a, criar: async () => Promise.reject(new Error("Google fora do ar")) };
    const r = await processarFila(executar, ctx, quebrado, AGORA);
    expect(r.enviados).toBe(0);
    expect(await estadoIntegracao(db, ctx)).toMatchObject({ erro: "Google fora do ar" });
    expect((await estadoIntegracao(db, ctx)).pendentes).toBeGreaterThan(0);
  });

  it("os triggers enfileiram sessão, apelido e compromisso", async () => {
    const ctx = await contextoLocal(db);
    const pendentes = async () => (await estadoIntegracao(db, ctx)).pendentes;
    const esvaziar = () => processarFila(executar, ctx, googleFalso().a, AGORA);
    await conectar(db, ctx, AGORA);
    await esvaziar();
    expect(await pendentes()).toBe(0);

    // Longe no futuro: o trigger do apelido olha o relógio do banco.
    const id = await criarSessaoAvulsa(db, { pacienteId: pid, inicio: "2999-01-02T12:00:00.000Z", duracaoMin: 50, valor: dinheiro(20000) });
    expect(await pendentes()).toBe(1);
    await esvaziar();
    await atualizarSessao(db, id, { duracaoMin: 80 }, AGORA);
    expect(await pendentes()).toBe(1);
    await esvaziar();
    await atualizarPaciente(db, pid, { apelido: "X.Y." }, AGORA);
    expect(await pendentes()).toBeGreaterThanOrEqual(1);
    await esvaziar();
    const c = await criarCompromisso(db, { tipo: "compromisso", titulo: "Supervisão", inicio: "2026-11-06T12:00:00.000Z", duracaoMin: 60, recorrencia: "FREQ=WEEKLY;BYDAY=FR" });
    expect(await pendentes()).toBe(1);
    await esvaziar();
    await excluirCompromisso(db, c, { alcance: "este", data: "2026-11-13" });
    expect(await pendentes()).toBe(1);
  });
});
