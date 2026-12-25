import { datasDaRegra, diaIso, escreverRegra } from "@consultorio/shared";
import type { Repeticao } from "@/components/formularios/FormCompromisso";

export interface DataHora {
  /** "yyyy-MM-dd" */
  data: string;
  /** "HH:mm" */
  horario: string;
}

/**
 * Todas as datas e horas a marcar: cada linha escolhida, repetida até `ate`. Linhas
 * incompletas ficam de fora; dia e hora iguais contam uma vez.
 */
export function iniciosDasSessoes(linhas: DataHora[], repeticao: Repeticao, ate: string): DataHora[] {
  const achadas = new Map<string, DataHora>();
  for (const { data, horario } of linhas) {
    if (!data || !horario) continue;
    let datas = [data];
    if (repeticao !== "nao") {
      if (!ate) continue;
      const freq = repeticao === "dia" ? "DAILY" : repeticao === "mes" ? "MONTHLY" : "WEEKLY";
      const regra = escreverRegra({ freq, intervalo: repeticao === "quinzena" ? 2 : 1, dias: freq === "WEEKLY" ? [diaIso(data)] : [], ate, vezes: null });
      datas = datasDaRegra(regra, data, ate);
    }
    for (const d of datas) achadas.set(`${d} ${horario}`, { data: d, horario });
  }
  return [...achadas.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, v]) => v);
}
