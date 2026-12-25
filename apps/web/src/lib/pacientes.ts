import type { Contrato, Paciente, Sessao } from "@consultorio/shared";

const DIAS = ["", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];
const DIAS_LONGOS = ["", "segunda", "terça", "quarta", "quinta", "sexta", "sábado", "domingo"];

function juntar(l: string[]): string {
  return l.length > 1 ? `${l.slice(0, -1).join(", ")} e ${l.at(-1)}` : (l[0] ?? "");
}

const temHorariosProprios = (c: Contrato) => c.diasSemana.some((d) => (c.horariosDia?.[String(d)] ?? c.horario) !== c.horario);

/** "08:00", ou "Seg 08:00 e Qui 15:00" quando os dias têm horários diferentes. */
export function descreverHorarios(c: Contrato): string {
  return temHorariosProprios(c) ? juntar(c.diasSemana.map((d) => `${DIAS[d]} ${c.horariosDia?.[String(d)] ?? c.horario}`)) : c.horario;
}

/** "Seg e Qui · 08:00" */
export function descreverGrade(c: Contrato | undefined): string {
  if (!c) return "Sem horário fixo";
  if (temHorariosProprios(c)) return descreverHorarios(c);
  return `${juntar(c.diasSemana.map((d) => DIAS[d]!))} · ${c.horario}`;
}

/** "1x por semana, às segundas" */
export function descreverFrequencia(c: Contrato): string {
  const dias = c.diasSemana.map((d) => DIAS_LONGOS[d] + "s");
  const lista = dias.length > 1 ? `${dias.slice(0, -1).join(", ")} e ${dias.at(-1)}` : dias[0];
  return `${c.frequencia}x por semana, às ${lista}`;
}

/**
 * Contrato vigente do paciente: o que cobre hoje; se não houver, o próximo a começar
 * (ex.: reajuste agendado) ou o último sem data de fim.
 */
export function contratoVigente(contratos: Contrato[], pacienteId: string, hoje = new Date().toISOString().slice(0, 10)): Contrato | undefined {
  const dele = contratos.filter((c) => c.pacienteId === pacienteId);
  return (
    dele.find((c) => c.vigenteDe <= hoje && (c.vigenteAte === null || c.vigenteAte >= hoje)) ??
    dele.find((c) => c.vigenteDe > hoje) ??
    dele.find((c) => c.vigenteAte === null)
  );
}

/** De onde vêm valor e duração sugeridos: o contrato vigente ou, sem ele, a última sessão. */
export function valorHabitual(contratos: Contrato[], sessoes: Sessao[], pacienteId: string): Contrato | Sessao | undefined {
  return contratoVigente(contratos, pacienteId) ?? sessoes.filter((s) => s.pacienteId === pacienteId).sort((a, b) => b.inicio.localeCompare(a.inicio))[0];
}

export const ESTILO_STATUS: Record<Paciente["status"], string> = {
  ativo: "border-[var(--st-realizada-bd)] text-[var(--st-realizada-fg)] bg-[var(--st-realizada-bg)]",
  pausa: "border-[var(--st-falta-bd)] text-[var(--st-falta-fg)] bg-[var(--st-falta-bg)]",
  alta: "border-[var(--st-agendada-bd)] text-[var(--st-agendada-fg)] bg-[var(--st-agendada-bg)]",
  interrompido: "border-[var(--st-cancelada-bd)] text-[var(--st-cancelada-fg)] bg-[var(--st-cancelada-bg)]",
};
