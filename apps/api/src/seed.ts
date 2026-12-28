/**
 * Dados FICTÍCIOS para testar o app (os mesmos mocks da Etapa 0), gravados no banco.
 * Só é usado quando você escolhe "começar com dados fictícios", nos testes visuais e nos
 * consultórios da versão de teste online.
 */
import { gerarMocks, type Mocks } from "@consultorio/shared";
import type { Db } from "./db/conexao";
import * as t from "./db/schema";
import { diaDaSemanaIso } from "./dominio/grade";
import { CONSULTORIO_LOCAL, definirMoedas } from "./servico";
import { chaveDiaNoFuso, FUSO_CONSULTORIO } from "@consultorio/shared";

/** Os ids são únicos no banco inteiro: fora do consultório local, levam o id do consultório na frente. */
function comPrefixo(m: Mocks, prefixo: string): Mocks {
  const p = (id: string) => prefixo + id;
  return {
    ...m,
    pacientes: m.pacientes.map((x) => ({ ...x, id: p(x.id) })),
    contratos: m.contratos.map((x) => ({ ...x, id: p(x.id), pacienteId: p(x.pacienteId) })),
    sessoes: m.sessoes.map((x) => ({ ...x, id: p(x.id), pacienteId: p(x.pacienteId) })),
    pagamentos: m.pagamentos.map((x) => ({ ...x, id: p(x.id), pacienteId: p(x.pacienteId), contaId: p(x.contaId), sessaoIds: x.sessaoIds.map(p) })),
    notas: m.notas.map((x) => ({ ...x, id: p(x.id), pacienteId: p(x.pacienteId), sessaoId: x.sessaoId && p(x.sessaoId) })),
    contas: m.contas.map((x) => ({ ...x, id: p(x.id) })),
    lancamentos: m.lancamentos.map((x) => ({ ...x, id: p(x.id), serieId: x.serieId && p(x.serieId) })),
    compromissos: m.compromissos.map((x) => ({ ...x, id: p(x.id) })),
  };
}

export async function semearFicticio(db: Db, agora: Date, consultorioId = CONSULTORIO_LOCAL) {
  const m = comPrefixo(gerarMocks(agora), consultorioId === CONSULTORIO_LOCAL ? "" : `${consultorioId}-`);
  // Os fictícios têm pacientes pagando em euro.
  await definirMoedas(db, [...new Set(m.contratos.map((k) => k.valor.moeda))], consultorioId);
  const contratoDoPaciente = new Map(m.contratos.map((k) => [k.pacienteId, k.id]));
  await db.transaction(async (tx) => {
    for (const c of m.contas) await tx.insert(t.contas).values(c);
    for (const p of m.pacientes) {
      await tx.insert(t.pacientes)
        .values({ ...p, contato: p.contato ?? null, arquivadoEm: null });
    }
    for (const k of m.contratos) {
      await tx.insert(t.contratos)
        .values({
          id: k.id,
          pacienteId: k.pacienteId,
          diasSemana: k.diasSemana,
          horario: k.horario,
          duracaoMin: k.duracaoMin,
          valorCentavos: k.valor.centavos,
          moeda: k.valor.moeda,
          cobranca: k.cobranca,
          vigenteDe: k.vigenteDe,
          vigenteAte: k.vigenteAte,
        });
    }
    for (const s of m.sessoes) {
      const dia = chaveDiaNoFuso(Date.parse(s.inicio), FUSO_CONSULTORIO);
      await tx.insert(t.sessoes)
        .values({
          id: s.id,
          pacienteId: s.pacienteId,
          contratoId: contratoDoPaciente.get(s.pacienteId) ?? null,
          vaga: `${dia}#${diaDaSemanaIso(dia)}`,
          inicio: s.inicio,
          duracaoMin: s.duracaoMin,
          estado: s.estado,
          valorCentavos: s.valor.centavos,
          moeda: s.valor.moeda,
        });
    }
    for (const n of m.notas) {
      await tx.insert(t.notas)
        .values({ ...n, sessaoId: n.sessaoId ?? null });
    }
    for (const pg of m.pagamentos) {
      await tx.insert(t.pagamentos)
        .values({
          id: pg.id,
          pacienteId: pg.pacienteId,
          valorCentavos: pg.valor.centavos,
          moeda: pg.valor.moeda,
          data: pg.data,
          meio: pg.meio,
          contaId: pg.contaId,
        });
      for (const sessaoId of pg.sessaoIds) await tx.insert(t.pagamentoSessoes).values({ pagamentoId: pg.id, sessaoId });
    }
    for (const l of m.lancamentos) {
      await tx.insert(t.lancamentos)
        .values({ ...l, valorCentavos: l.valor.centavos, moeda: l.valor.moeda });
    }
    for (const c of m.cotacoes) await tx.insert(t.cotacoes).values(c);
    for (const { excecoes, ...c } of m.compromissos) {
      await tx.insert(t.compromissos).values(c);
      for (const e of excecoes) await tx.insert(t.compromissosExcecoes).values({ ...e, compromissoId: c.id });
    }
  });
}
