import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { FUSO_CONSULTORIO, type Preferencias, type PreferenciasParciais, type TamanhoTexto, type Tema } from "@consultorio/shared";
import { gravarPreferencia, lerPreferencia } from "@/lib/storage";
import { PALETA_PADRAO, PALETAS } from "@/lib/paletas";

export type { TamanhoTexto, Tema };

/** Tamanho base do rem: tudo (texto, espaçamentos) acompanha. */
export const ESCALA_TEXTO: Record<TamanhoTexto, string> = { normal: "100%", grande: "112.5%", maior: "125%" };

const PADRAO: Preferencias = {
  tema: "sistema",
  fusoPrincipal: FUSO_CONSULTORIO,
  fusoSecundario: null,
  modoDiscreto: false,
  paleta: PALETA_PADRAO.id,
  corPersonalizada: { matiz: PALETA_PADRAO.matiz, croma: PALETA_PADRAO.croma },
  tamanhoTexto: "normal",
  guiaDispensado: false,
  moedaExibicao: "separada",
};

/** Matiz e intensidade efetivos da paleta escolhida. */
export function corDaPaleta(p: Pick<Preferencias, "paleta" | "corPersonalizada">): { matiz: number; croma: number } {
  if (p.paleta === "personalizada") return p.corPersonalizada;
  return PALETAS.find((x) => x.id === p.paleta) ?? PALETA_PADRAO;
}

const CHAVE = "consultorio:preferencias";

interface Ctx extends Preferencias {
  atualizar: (p: Partial<Preferencias>) => void;
  temaEfetivo: "claro" | "escuro";
  /** Aplica o que veio do servidor, sem avisar `aoMudar`. */
  aplicar: (p: PreferenciasParciais) => void;
  /** Quem guarda as mudanças no servidor (com login); null = ninguém. */
  aoMudar: (fn: ((p: PreferenciasParciais) => void) | null) => void;
}

const PreferenciasCtx = createContext<Ctx | null>(null);

function prefereEscuro(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function PreferenciasProvider({ children }: { children: ReactNode }) {
  const [prefs, setPrefs] = useState<Preferencias>(() => ({ ...PADRAO, ...lerPreferencia(CHAVE, {}) }));
  const [sistemaEscuro, setSistemaEscuro] = useState(prefereEscuro);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const ouvir = () => setSistemaEscuro(mq.matches);
    mq.addEventListener("change", ouvir);
    return () => mq.removeEventListener("change", ouvir);
  }, []);

  const temaEfetivo = prefs.tema === "sistema" ? (sistemaEscuro ? "escuro" : "claro") : prefs.tema;

  useEffect(() => {
    document.documentElement.classList.toggle("dark", temaEfetivo === "escuro");
  }, [temaEfetivo]);

  const { matiz, croma } = corDaPaleta(prefs);
  useEffect(() => {
    const raiz = document.documentElement.style;
    raiz.setProperty("--matiz", String(matiz));
    raiz.setProperty("--croma", String(croma));
  }, [matiz, croma]);

  useEffect(() => {
    document.documentElement.style.fontSize = ESCALA_TEXTO[prefs.tamanhoTexto] ?? "100%";
  }, [prefs.tamanhoTexto]);

  const ouvinte = useRef<((p: PreferenciasParciais) => void) | null>(null);
  const aoMudar = useCallback<Ctx["aoMudar"]>((fn) => {
    ouvinte.current = fn;
  }, []);
  const aplicar = useCallback<Ctx["aplicar"]>(
    (p) =>
      setPrefs((atual) => {
        const novo = { ...atual, ...p };
        gravarPreferencia(CHAVE, novo);
        return novo;
      }),
    [],
  );

  const valor = useMemo<Ctx>(
    () => ({
      ...prefs,
      temaEfetivo,
      aplicar,
      aoMudar,
      atualizar: (p) => {
        aplicar(p);
        ouvinte.current?.(p);
      },
    }),
    [prefs, temaEfetivo, aplicar, aoMudar],
  );

  return <PreferenciasCtx.Provider value={valor}>{children}</PreferenciasCtx.Provider>;
}

export function usePreferencias(): Ctx {
  const ctx = useContext(PreferenciasCtx);
  if (!ctx) throw new Error("usePreferencias fora do PreferenciasProvider");
  return ctx;
}
