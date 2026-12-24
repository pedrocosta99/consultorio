import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { lerCofre, substituirTudo } from "./backup";
import { abrirBanco, noConsultorio, type Db } from "./db/conexao";
import { carregar, despejar } from "./despejo";
import { cifrar } from "./infra/cofre";
import { lerArquivoSqlite } from "./legado";
import { buscar, carregarConsultorio, CONSULTORIO_LOCAL } from "./servico";

const AGORA = new Date("2026-11-04T17:30:00Z");
const pasta = fs.mkdtempSync(path.join(os.tmpdir(), "consultorio-legado-"));
process.env.CONSULTORIO_DADOS = pasta;
process.env.CONSULTORIO_AGORA = AGORA.toISOString();
const arquivo = path.join(pasta, "antigo.db");
let sqlite: Database.Database;
let db: Db;

beforeAll(async () => {
  sqlite = new Database(arquivo);
  sqlite.pragma("journal_mode = WAL"); // como o app antigo: parte dos dados fica no -wal
  migrate(drizzle(sqlite), { migrationsFolder: path.resolve(import.meta.dirname, "../drizzle-sqlite") });
  sqlite.exec(`
    insert into meta_sistema values ('dispositivo_id', 'abc');
    update configuracoes set moedas = '["BRL","EUR"]';
    insert into contas values ('c9', 'Primeira', 'Banco', 'BR', 'BRL', 'corrente', 1), ('c1', 'Segunda', 'Banco', 'BR', 'BRL', 'corrente', 0);
    insert into pacientes (id, nome, apelido, origem, modalidade, status, inicio_em, fuso) values ('p1', 'Fulana Teste', 'F.T.', 'particular', 'online', 'pausa', '2026-10-01', 'America/Sao_Paulo');
    insert into contratos (id, paciente_id, dias_semana, horario, horarios_dia, duracao_min, valor_centavos, moeda, cobranca, vigente_de)
      values ('k1', 'p1', '[1,4]', '08:00', '{"4":"10:00"}', 50, 25000, 'BRL', 'sessao', '2026-10-01');
    insert into sessoes (id, paciente_id, contrato_id, vaga, inicio, duracao_min, estado, valor_centavos, moeda)
      values ('s1', 'p1', 'k1', '2026-10-05#1', '2026-10-05T11:00:00.000Z', 50, 'realizada', 25000, 'BRL');
    insert into pagamentos (id, paciente_id, valor_centavos, moeda, data, meio, conta_id) values ('pg1', 'p1', 25000, 'BRL', '2026-10-05', 'pix', 'c9');
    insert into pagamento_sessoes values ('pg1', 's1');
    insert into notas (id, paciente_id, sessao_id, tipo, texto, tags, levar_supervisao, natureza, criado_em)
      values ('n1', 'p1', 's1', 'sessao', 'Sonho com a mãe', '["sonho"]', 1, 'pessoal', '2026-10-05T12:00:00.000Z');
    insert into acessos (consultorio_id, usuario_id, acao, paciente_id, em) values ('cons_local', 'u_local', 'abriu_ficha', 'p1', '2026-10-05T12:00:00.000Z');
  `);
  db = (await abrirBanco("pglite:memoria")).db;
});
afterAll(() => {
  sqlite.close();
  fs.rmSync(pasta, { recursive: true, force: true });
});

const conferir = () =>
  noConsultorio(db, CONSULTORIO_LOCAL, async (tx) => {
    const p = await carregarConsultorio(tx, AGORA);
    expect(p.moedas).toEqual(["BRL", "EUR"]);
    expect(p.contas.map((c) => [c.id, c.ativa])).toEqual([["c9", true], ["c1", false]]); // na ordem de cadastro
    expect(p.contratos[0]).toMatchObject({ diasSemana: [1, 4], horariosDia: { "4": "10:00" }, vigenteDe: "2026-10-01" });
    expect(p.sessoes).toMatchObject([{ id: "s1", inicio: "2026-10-05T11:00:00.000Z", pago: true }]);
    expect(p.pagamentos).toMatchObject([{ id: "pg1", data: "2026-10-05", sessaoIds: ["s1"] }]);
    expect(p.notas).toMatchObject([{ id: "n1", tags: ["sonho"], levarSupervisao: true, criadoEm: "2026-10-05T12:00:00.000Z" }]);
    expect((await buscar(tx, "mae"))[0]!.refId).toBe("n1");
  });

describe("importação do banco antigo (SQLite)", () => {
  it("lê o .db em uso, com o -wal, sem mudar o original", async () => {
    const antes = fs.readFileSync(arquivo);
    await substituirTudo(db, lerArquivoSqlite(arquivo));
    await conferir();
    expect(fs.readFileSync(arquivo).equals(antes)).toBe(true);
    expect(fs.readdirSync(pasta).filter((f) => f.startsWith(".importando"))).toEqual([]);
  });

  it("lê um .cofre antigo", async () => {
    const copia = path.join(pasta, "copia.db");
    sqlite.prepare("VACUUM INTO ?").run(copia);
    const cofre = path.join(pasta, "antigo.cofre");
    fs.writeFileSync(cofre, cifrar(fs.readFileSync(copia), "frase longa", { versaoEsquema: "14", dispositivoId: "abc", criadoEm: AGORA.toISOString() }));
    await substituirTudo(db, lerCofre(cofre, "frase longa"));
    await conferir();
  });

  it("ida e volta pelo formato novo; despejo com dado inválido não muda nada", async () => {
    const d = JSON.parse(JSON.stringify(await despejar(db)));
    await carregar(db, d);
    expect(JSON.parse(JSON.stringify(await despejar(db)))).toEqual(d);
    d.tabelas.notas[0].pacienteId = "nao-existe";
    await expect(carregar(db, d)).rejects.toThrow(/tabela "notas"/);
    await conferir();
    await expect(carregar(db, { ...d, migracoes: 999 })).rejects.toThrow(/versão mais nova/);
  });

  it("arquivo que não é do app é recusado", () => {
    const outro = path.join(pasta, "outro.db");
    fs.writeFileSync(outro, "qualquer coisa");
    expect(() => lerArquivoSqlite(outro)).toThrow(/não é um banco do app/);
  });
});
