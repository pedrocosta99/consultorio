/**
 * Quem está usando e em qual consultório. Na versão local há um consultório e um
 * usuário fixos ("dono"); com o login (Fase 6.3) o contexto vem do token.
 */
import { z } from "zod";

export const PAPEIS = ["dono", "profissional", "suporte"] as const;
export type Papel = (typeof PAPEIS)[number];

export const ROTULO_PAPEL: Record<Papel, string> = {
  dono: "Dono",
  profissional: "Profissional",
  suporte: "Suporte",
};

/** Contexto de cada requisição na API. */
export interface Contexto {
  usuarioId: string;
  consultorioId: string;
  papel: Papel;
}

export const sessaoUsuarioSchema = z.object({
  usuario: z.object({ id: z.string(), nome: z.string(), email: z.string() }),
  consultorio: z.object({ id: z.string(), nome: z.string() }),
  papel: z.enum(PAPEIS),
}).meta({ id: "SessaoUsuario" });
export type SessaoUsuario = z.infer<typeof sessaoUsuarioSchema>;

export const ACOES_ACESSO = ["abriu_ficha", "exportou_prontuario", "buscou"] as const;

/** Linha do registro de acesso: quem abriu o quê e quando (nunca o conteúdo). */
export const acessoSchema = z
  .object({ em: z.iso.datetime(), acao: z.enum(ACOES_ACESSO), pacienteId: z.string().nullable(), usuario: z.string() })
  .meta({ id: "Acesso" });
export type Acesso = z.infer<typeof acessoSchema>;

/** Suporte ajuda com a conta, mas não lê notas clínicas nem prontuários. */
export function podeLerClinico(papel: Papel): boolean {
  return papel === "dono" || papel === "profissional";
}

// ── Login ────────────────────────────────────────────────────

/** Por que a API recusou uma conta que entrou: a tela decide o próximo passo. */
export const CODIGOS_ACESSO = ["entrar", "sem_acesso"] as const;
export type CodigoAcesso = (typeof CODIGOS_ACESSO)[number];

/**
 * Como este servidor deixa entrar. "local": abre direto, sem login (só nesta máquina).
 * "login": Identity Platform; a chave do Firebase é pública por natureza.
 */
/** Versão de teste online: a tela avisa que só cabem dados fictícios. */
const teste = z.boolean();

export const modoAcessoSchema = z
  .discriminatedUnion("modo", [
    z.object({ modo: z.literal("local"), teste }),
    z.object({
      modo: z.literal("login"),
      projeto: z.string(),
      chave: z.string(),
      dominio: z.string(),
      teste,
      /** URL do emulador do Firebase Auth (desenvolvimento), ou null. */
      emulador: z.string().nullable(),
    }),
  ])
  .meta({ id: "ModoAcesso" });
export type ModoAcesso = z.infer<typeof modoAcessoSchema>;

export const DIAS_CONVITE = 7;

const emailSchema = z.string().trim().toLowerCase().pipe(z.email("E-mail inválido").max(254));

export const conviteEntradaSchema = z.object({ email: emailSchema, papel: z.enum(PAPEIS) });
export type ConviteEntrada = z.infer<typeof conviteEntradaSchema>;

/** Convite ainda não usado, para quem administra. */
export const conviteSchema = z
  .object({ id: z.string(), email: z.string(), papel: z.enum(PAPEIS), expiraEm: z.iso.datetime(), criadoEm: z.iso.datetime() })
  .meta({ id: "Convite" });
export type Convite = z.infer<typeof conviteSchema>;

/** O que quem tem o link vê antes de criar o acesso. */
export const conviteAbertoSchema = z.object({ email: z.string(), consultorio: z.string(), papel: z.enum(PAPEIS) }).meta({ id: "ConviteAberto" });
export type ConviteAberto = z.infer<typeof conviteAbertoSchema>;

export const membroSchema = z
  .object({ usuarioId: z.string(), nome: z.string(), email: z.string(), papel: z.enum(PAPEIS), voce: z.boolean() })
  .meta({ id: "Membro" });
export type Membro = z.infer<typeof membroSchema>;
