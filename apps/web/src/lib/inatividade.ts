/**
 * Bloqueio por inatividade (com login). O último uso fica no localStorage, então vale para
 * todas as abas e também para quem fecha o navegador e volta depois.
 */
import { gravarPreferencia, lerPreferencia } from "./storage";

export const MINUTOS_INATIVIDADE = 30;
const CHAVE = "consultorio:ultimo-uso";

export const marcarAtividade = (agora = Date.now()) => gravarPreferencia(CHAVE, agora);
export const apagarAtividade = () => gravarPreferencia(CHAVE, 0);

/** Sem registro também conta como inativo. */
export function inativo(agora = Date.now()): boolean {
  return agora - lerPreferencia<number>(CHAVE, 0) >= MINUTOS_INATIVIDADE * 60_000;
}

/** Observa o uso desta aba; chama `aoVencer` quando ninguém usa o app em nenhuma delas. */
export function vigiarInatividade(aoVencer: () => void): () => void {
  let ultima = Date.now();
  let vencido = false;
  const conferir = () => {
    if (vencido || !inativo()) return;
    vencido = true;
    aoVencer();
  };
  const usou = () => {
    // Antes de contar o uso: voltar ao computador depois do prazo não renova a sessão.
    conferir();
    if (vencido || Date.now() - ultima < 10_000) return;
    ultima = Date.now();
    marcarAtividade(ultima);
  };
  const eventos = ["pointerdown", "keydown", "wheel", "touchstart"] as const;
  for (const e of eventos) window.addEventListener(e, usou, { passive: true, capture: true });
  document.addEventListener("visibilitychange", conferir);
  const t = window.setInterval(conferir, 15_000);
  return () => {
    for (const e of eventos) window.removeEventListener(e, usou, { capture: true });
    document.removeEventListener("visibilitychange", conferir);
    window.clearInterval(t);
  };
}
