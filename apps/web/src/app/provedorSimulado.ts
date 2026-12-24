/**
 * Versão local: abre direto, como o dono. `?mock=deslogado` mostra as telas de acesso, com
 * respostas inventadas: qualquer e-mail e senha entram; e-mail com "mfa" pede o código; com
 * "semacesso" cai em "sem acesso".
 */
import type { SessaoUsuario } from "@consultorio/shared";
import { api } from "@/lib/api";
import type { ProvedorAcesso, ResultadoEntrada } from "./provedorAcesso";

const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function provedorSimulado(): ProvedorAcesso {
  let logado = new URLSearchParams(window.location.search).get("mock") !== "deslogado";
  const entrar = async (): Promise<ResultadoEntrada> => {
    logado = true;
    return { tipo: "entrou" };
  };
  return {
    atual: async () => (logado ? api<SessaoUsuario>("GET", "/sessao") : null),
    entrarComGoogle: async () => {
      await espera(300);
      return entrar();
    },
    entrarComSenha: async (email) => {
      await espera(300);
      if (email.includes("semacesso")) return { tipo: "sem_acesso", email };
      if (email.includes("mfa")) return { tipo: "codigo" };
      return entrar();
    },
    confirmarCodigo: async (codigo) => {
      await espera(200);
      if (!/^\d{6}$/.test(codigo)) throw new Error("O código tem 6 números.");
      return entrar();
    },
    enviarRecuperacao: async () => {
      await espera(300);
    },
    abrirConvite: async () => null,
    aceitarConvite: async () => {
      await espera(300);
      return entrar();
    },
    metodos: () => null,
    sair: async () => {
      logado = false;
    },
  };
}
