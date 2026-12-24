/** O que as telas de acesso precisam de quem faz o login (Firebase ou a simulação). */
import type { ConviteAberto, SessaoUsuario } from "@consultorio/shared";

export type ResultadoEntrada =
  | { tipo: "entrou" }
  /** Falta o código do autenticador. */
  | { tipo: "codigo" }
  | { tipo: "sem_acesso"; email: string };

export interface MetodosLogin {
  google: boolean;
  senha: boolean;
}

export interface ProvedorAcesso {
  /** Sessão atual, ou null se ninguém entrou. */
  atual(): Promise<SessaoUsuario | null>;
  entrarComGoogle(): Promise<ResultadoEntrada>;
  entrarComSenha(email: string, senha: string): Promise<ResultadoEntrada>;
  /** Segundo fator, para contas que tenham um app autenticador ligado. */
  confirmarCodigo(codigo: string): Promise<ResultadoEntrada>;
  /** Manda o link de nova senha (a resposta não diz se a conta existe). */
  enviarRecuperacao(email: string): Promise<void>;
  /** Dados do convite do link; null = simulação. */
  abrirConvite(token: string): Promise<ConviteAberto | null>;
  aceitarConvite(token: string, dados: { nome: string; senha: string } | "google"): Promise<ResultadoEntrada>;
  /** Como esta conta entra; null = simulação. */
  metodos(): MetodosLogin | null;
  sair(): Promise<void>;
}
