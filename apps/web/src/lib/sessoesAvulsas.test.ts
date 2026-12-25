import { describe, expect, it } from "vitest";
import { iniciosDasSessoes } from "./sessoesAvulsas";
import { descreverGrade } from "./pacientes";

const juntar = (...a: Parameters<typeof iniciosDasSessoes>) => iniciosDasSessoes(...a).map((d) => `${d.data} ${d.horario}`);

describe("sessões em horários livres", () => {
  it("sem repetição: cada linha uma vez, em ordem, sem repetidas nem incompletas", () => {
    expect(
      juntar([{ data: "2026-11-13", horario: "17:30" }, { data: "2026-11-10", horario: "15:00" }, { data: "2026-11-10", horario: "15:00" }, { data: "2026-11-11", horario: "" }], "nao", ""),
    ).toEqual(["2026-11-10 15:00", "2026-11-13 17:30"]);
  });
  it("cada linha se repete no próprio dia e hora", () => {
    expect(juntar([{ data: "2026-11-10", horario: "15:00" }, { data: "2026-11-13", horario: "09:00" }], "quinzena", "2026-11-27")).toEqual([
      "2026-11-10 15:00",
      "2026-11-13 09:00",
      "2026-11-24 15:00",
      "2026-11-27 09:00",
    ]);
  });
  it("fim antes do início ou vazio: nada", () => {
    expect(juntar([{ data: "2026-11-10", horario: "15:00" }], "semana", "2026-11-01")).toEqual([]);
    expect(juntar([{ data: "2026-11-10", horario: "15:00" }], "semana", "")).toEqual([]);
  });
});

it("a grade mostra o horário próprio de cada dia", () => {
  const base = { id: "k", pacienteId: "p", frequencia: 2, diasSemana: [2, 4], horario: "10:00", duracaoMin: 50, valor: { centavos: 1, moeda: "BRL" }, cobranca: "sessao", politicaFaltas: "", vigenteDe: "2026-11-01", vigenteAte: null } as const;
  expect(descreverGrade({ ...base, diasSemana: [2, 4] })).toBe("Ter e Qui · 10:00");
  expect(descreverGrade({ ...base, diasSemana: [2, 4], horariosDia: { "4": "15:00" } })).toBe("Ter 10:00 e Qui 15:00");
});
