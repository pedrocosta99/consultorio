/**
 * Sessão de quem está usando o app. O servidor diz como se entra (`GET /acesso`):
 *
 *   local  → abre direto, como o dono; `?mock=deslogado` mostra as telas de acesso
 *   login  → Identity Platform (Firebase Auth), ou o emulador no desenvolvimento
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { podeLerClinico, type ModoAcesso, type PreferenciasParciais, type SessaoUsuario } from "@consultorio/shared";
import { api, aoRecusar } from "@/lib/api";
import { vigiarInatividade } from "@/lib/inatividade";
import { usePreferencias } from "./preferencias";
import type { ProvedorAcesso } from "./provedorAcesso";
import { provedorSimulado } from "./provedorSimulado";

export type { ResultadoEntrada } from "./provedorAcesso";
export type MotivoSaida = "inatividade" | "vencida";

type Estado = "carregando" | "entrou" | "saiu" | "erro";

interface Ctx {
  estado: Estado;
  sessao: SessaoUsuario | null;
  provedor: ProvedorAcesso;
  /** Relê a sessão depois de entrar. */
  atualizar: () => Promise<void>;
  sair: (motivo?: MotivoSaida) => Promise<void>;
  /** Versão local, sem login. */
  simulado: boolean;
  /** Fora desta máquina: sem backup em pasta nem dados fictícios. */
  naNuvem: boolean;
  /** Versão de teste online: só dados fictícios. */
  teste: boolean;
  /** Mensagem quando não deu para falar com o servidor (estado "erro"). */
  erro: string | null;
}

const SessaoCtx = createContext<Ctx | null>(null);

export function SessaoProvider({ children }: { children: ReactNode }) {
  const [provedor, setProvedor] = useState<ProvedorAcesso>(provedorSimulado);
  const [modo, setModo] = useState<ModoAcesso | null>(null);
  const [sessao, setSessao] = useState<SessaoUsuario | null>(null);
  const [estado, setEstado] = useState<Estado>("carregando");
  const [erro, setErro] = useState<string | null>(null);
  const atualRef = useRef<{ provedor: ProvedorAcesso; modo: ModoAcesso } | null>(null);
  const comLogin = modo?.modo === "login";

  const sair = useCallback(async (motivo?: MotivoSaida) => {
    const a = atualRef.current;
    await a?.provedor.sair();
    // Com login, recarrega a página: nada do que estava aberto fica na memória.
    if (a?.modo.modo === "login") return window.location.replace(`/entrar${motivo ? `?motivo=${motivo}` : ""}`);
    setSessao(null);
    setEstado("saiu");
  }, []);

  const atualizar = useCallback(async () => {
    try {
      if (!atualRef.current) {
        const m = await api<ModoAcesso>("GET", "/acesso");
        const p = m.modo === "login" ? (await import("./provedorFirebase")).provedorFirebase(m, () => void sair()) : provedor;
        // O StrictMode chama duas vezes no desenvolvimento: vale o primeiro.
        atualRef.current ??= { provedor: p, modo: m };
        setProvedor(atualRef.current.provedor);
        setModo(m);
      }
      const s = await atualRef.current.provedor.atual();
      setSessao(s);
      setEstado(s ? "entrou" : "saiu");
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível abrir o app.");
      setEstado("erro");
    }
  }, [provedor, sair]);

  const iniciado = useRef(false);
  useEffect(() => {
    if (iniciado.current) return;
    iniciado.current = true;
    void atualizar();
  }, [atualizar]);

  useEffect(() => {
    if (!comLogin || estado !== "entrou") return;
    aoRecusar(() => void sair("vencida"));
    const parar = vigiarInatividade(() => void sair("inatividade"));
    return () => {
      aoRecusar(null);
      parar();
    };
  }, [comLogin, estado, sair]);

  const valor = useMemo<Ctx>(
    () => ({ estado, sessao, provedor, atualizar, sair, simulado: !comLogin, naNuvem: modo?.modo === "login" && !modo.emulador, teste: !!modo?.teste, erro }),
    [estado, sessao, provedor, atualizar, sair, comLogin, modo, erro],
  );
  return (
    <SessaoCtx.Provider value={valor}>
      {comLogin && estado === "entrou" && <PreferenciasNoServidor />}
      {children}
    </SessaoCtx.Provider>
  );
}

/** Com login, as preferências acompanham a pessoa: vêm do servidor e cada mudança vai para lá. */
function PreferenciasNoServidor() {
  const { aplicar, aoMudar } = usePreferencias();
  useEffect(() => {
    let vivo = true;
    let pendente: PreferenciasParciais = {};
    let t: number | undefined;
    const enviar = () => {
      const p = pendente;
      pendente = {};
      // Se falhar, a preferência continua valendo neste navegador.
      if (Object.keys(p).length) api("PATCH", "/preferencias", p).catch(() => {});
    };
    aoMudar((p) => {
      pendente = { ...pendente, ...p };
      window.clearTimeout(t);
      t = window.setTimeout(enviar, 400);
    });
    api<PreferenciasParciais>("GET", "/preferencias")
      .then((p) => vivo && aplicar({ ...p, ...pendente }))
      .catch(() => {});
    return () => {
      vivo = false;
      aoMudar(null);
      window.clearTimeout(t);
      enviar();
    };
  }, [aplicar, aoMudar]);
  return null;
}

export function useSessao(): Ctx {
  const c = useContext(SessaoCtx);
  if (!c) throw new Error("useSessao fora do SessaoProvider");
  return c;
}

/** Notas e prontuário: só quem atende. */
export function useClinico(): boolean {
  const { sessao } = useSessao();
  return !sessao || podeLerClinico(sessao.papel);
}
