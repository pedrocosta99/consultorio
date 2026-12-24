import { eq, getTableName, sql } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { dinheiro } from "@consultorio/shared";
import { TABELAS } from "../despejo";
import { buscar, carregarConsultorio, CONSULTORIO_LOCAL, criarConta, criarLancamento, criarNota, criarPaciente, excluirNota, ErroDominio } from "../servico";
import { abrirBanco, noConsultorio, type Db } from "./conexao";
import * as t from "./schema";

const AGORA = new Date("2026-11-04T17:30:00Z");
const OUTRO = "cons_outro";
const paciente = { nome: "Paciente Teste", apelido: "P.T.", origem: "particular", modalidade: "online", status: "ativo", inicioEm: "2026-11-01", fuso: "America/Sao_Paulo" } as const;

/** O Postgres diz por que recusou na causa do erro do Drizzle. */
const motivo = (p: Promise<unknown>) => p.then(() => "aceitou", (e: { cause?: Error }) => e.cause?.message ?? String(e));

describe("isolamento por consultório (RLS)", () => {
  let dono: Db;
  let notaId: string;
  let pacienteId: string;

  beforeAll(async () => {
    dono = (await abrirBanco("pglite:memoria")).db;
    await dono.insert(t.consultorios).values({ id: OUTRO, nome: "Outro", fuso: "America/Sao_Paulo" });
    await noConsultorio(dono, CONSULTORIO_LOCAL, async (db) => {
      await criarConta(db, { nome: "Conta", instituicao: "Banco", pais: "BR", moeda: "BRL", tipo: "corrente" });
      pacienteId = await criarPaciente(db, { ...paciente, pontosFixos: "sonho recorrente" });
      notaId = await criarNota(db, { pacienteId, texto: "sonho com escadas" });
      await criarLancamento(db, { tipo: "saida", descricao: "Sala", valor: dinheiro(100), data: "2026-11-01", categoria: "Aluguel" });
    });
  });

  it("um consultório não lê, não busca e não altera nada do outro", async () => {
    await noConsultorio(dono, OUTRO, async (db) => {
      const p = await carregarConsultorio(db, AGORA, OUTRO);
      expect([p.pacientes, p.notas, p.contas, p.lancamentos]).toEqual([[], [], [], []]);
      expect(await buscar(db, "sonho")).toEqual([]);
      await expect(excluirNota(db, notaId)).rejects.toThrow(ErroDominio);
      await expect(criarNota(db, { pacienteId, texto: "x" })).rejects.toThrow(/Paciente não encontrado/);
      expect(await db.select().from(t.usuarios)).toEqual([]);
    });
    await noConsultorio(dono, CONSULTORIO_LOCAL, async (db) => expect(await buscar(db, "sonho")).toHaveLength(2));
  });

  it("não dá para gravar em nome de outro consultório", async () => {
    const r = noConsultorio(dono, OUTRO, (db) => db.insert(t.feriados).values({ consultorioId: CONSULTORIO_LOCAL, data: "2026-12-25", descricao: "Natal" }).execute());
    expect(await motivo(r)).toMatch(/row-level security/);
  });

  it("a mesma data de feriado vale nos dois", async () => {
    for (const c of [CONSULTORIO_LOCAL, OUTRO]) {
      await noConsultorio(dono, c, (db) => db.insert(t.feriados).values({ data: "2026-12-25", descricao: "Natal" }).execute());
    }
    expect(await dono.select().from(t.feriados).where(eq(t.feriados.data, "2026-12-25"))).toHaveLength(2);
  });

  it("as requisições não apagam o registro de acesso nem leem meta_sistema", async () => {
    expect(await motivo(noConsultorio(dono, CONSULTORIO_LOCAL, (db) => db.delete(t.acessos).execute()))).toMatch(/permission denied/);
    expect(await motivo(noConsultorio(dono, CONSULTORIO_LOCAL, (db) => db.select().from(t.metaSistema).execute()))).toMatch(/permission denied/);
  });

  it("toda tabela tem RLS ligado e entra no backup (exceto meta_sistema)", async () => {
    const r = (await dono.execute(sql`select relname, relrowsecurity from pg_class where relkind = 'r' and relnamespace = 'public'::regnamespace`)) as unknown as {
      rows: { relname: string; relrowsecurity: boolean }[];
    };
    expect(r.rows.filter((x) => !x.relrowsecurity).map((x) => x.relname)).toEqual(["meta_sistema"]);
    expect(Object.values(TABELAS).map(getTableName).sort()).toEqual(r.rows.map((x) => x.relname).filter((n) => n !== "meta_sistema").sort());
  });
});
