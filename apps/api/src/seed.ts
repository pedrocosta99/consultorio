/**
 * Dados FICTÍCIOS para testar o app (os mesmos mocks da Etapa 0), gravados no banco.
 * Só é usado quando você escolhe "começar com dados fictícios" ou nos testes visuais.
 */
import { gerarMocks } from "@consultorio/shared";
import type { Db } from "./db/conexao";
import * as t from "./db/schema";
import { diaDaSemanaIso } from "./dominio/grade";
import { definirMoedas } from "./servico";
import { chaveDiaNoFuso, FUSO_CONSULTORIO } from "@consultorio/shared";

export async function semearFicticio(db: Db, agora: Date) {
  const m = gerarMocks(agora);
  // Os fictícios têm pacientes pagando em euro.
  await definirMoedas(db, [...new Set(m.contratos.map((k) => k.valor.moeda))]);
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
