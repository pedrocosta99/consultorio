/**
 * Quem está chamando a API. Com login, vem do ID token do Identity Platform (Firebase Auth); o
 * consultório e o papel vêm da tabela `membros`, lida a cada requisição (tirar alguém vale na hora).
 *
 * As funções que recebem `dono` usam a conexão que ignora o RLS, porque rodam antes de se saber
 * o consultório: só o que está aqui, sempre filtrando por uid ou pelo hash do convite.
 */
import { createHash, randomBytes } from "node:crypto";
import { and, asc, desc, eq, gt, isNull } from "drizzle-orm";
import { createRemoteJWKSet, errors, jwtVerify, UnsecuredJWT, type JWTPayload, type JWTVerifyGetKey } from "jose";
import { z } from "zod";
import { DIAS_CONVITE, preferenciasSchema, type Contexto, type Convite, type ConviteAberto, type ConviteEntrada, type Membro, type PreferenciasParciais } from "@consultorio/shared";
import type { Db } from "./db/conexao";
import * as t from "./db/schema";
import type { ConfigLogin } from "./infra/config";
import { ErroDominio, novoId } from "./servico";

/** Depois disto, só entrando de novo (o bloqueio por inatividade é da tela). */
const SESSAO_MAXIMA_S = 12 * 60 * 60;
const CHAVES_GOOGLE = new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com");

export interface Identidade {
  uid: string;
  email: string;
  emailVerificado: boolean;
  nome: string | null;
}

const conteudoSchema = z.object({
  sub: z.string().min(1).max(128),
  email: z.string().min(3),
  email_verified: z.boolean().default(false),
  name: z.string().optional(),
  auth_time: z.number(),
});

let chavesGoogle: JWTVerifyGetKey | null = null;

const recusar = (mensagem = "Entre na sua conta para continuar.") => new ErroDominio(401, mensagem, "entrar");

/** Confere assinatura, projeto e validade do token. `chaves` só muda nos testes. */
export async function verificarToken(token: string, login: ConfigLogin, chaves?: JWTVerifyGetKey): Promise<Identidade> {
  const regras = { issuer: `https://securetoken.google.com/${login.projeto}`, audience: login.projeto, requiredClaims: ["exp", "iat", "sub"] };
  let conteudo: JWTPayload;
  try {
    // Emulador: tokens sem assinatura. lerLogin() garante que ele só existe nesta máquina.
    if (login.emulador) conteudo = UnsecuredJWT.decode(token, regras).payload;
    else conteudo = (await jwtVerify(token, chaves ?? (chavesGoogle ??= createRemoteJWKSet(CHAVES_GOOGLE)), { ...regras, algorithms: ["RS256"] })).payload;
  } catch (e) {
    // Token ruim é 401; não conseguir baixar as chaves do Google é problema nosso.
    const doToken = e instanceof errors.JOSEError && !(e instanceof errors.JWKSTimeout) && e.code !== "ERR_JOSE_GENERIC";
    if (doToken) throw recusar();
    throw new ErroDominio(503, "Não foi possível conferir o login agora. Tente de novo em instantes.");
  }
  const c = conteudoSchema.safeParse(conteudo);
  if (!c.success) throw recusar();
  const segundos = Date.now() / 1000;
  if (c.data.auth_time > segundos + 60) throw recusar();
  if (segundos - c.data.auth_time > SESSAO_MAXIMA_S) throw recusar("Sua sessão terminou. Entre de novo.");
  return {
    uid: c.data.sub,
    email: c.data.email.toLowerCase(),
    emailVerificado: c.data.email_verified,
    nome: c.data.name ?? null,
  };
}

/** Consultório e papel de quem entrou. Com mais de um consultório, vale o primeiro (a escolha vem com a Fase 7). */
export async function contextoDe(dono: Db, i: Identidade): Promise<Contexto> {
  const [m] = await dono
    .select({ usuarioId: t.membros.usuarioId, consultorioId: t.membros.consultorioId, papel: t.membros.papel })
    .from(t.membros)
    .innerJoin(t.usuarios, eq(t.usuarios.id, t.membros.usuarioId))
    .where(eq(t.usuarios.uidExterno, i.uid))
    .orderBy(asc(t.membros.criadoEm), asc(t.membros.consultorioId))
    .limit(1);
  if (!m) throw new ErroDominio(403, "Sua conta não faz parte de nenhum consultório.", "sem_acesso");
  return m;
}

// ── Convites ─────────────────────────────────────────────────

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const CONVITE_INVALIDO = "Este convite não vale mais. Peça um novo a quem administra o consultório.";

/** Cria o convite e devolve o token do link: é a única vez que ele aparece. */
export async function criarConvite(db: Db, e: ConviteEntrada, criadoPor: string | null, consultorioId?: string): Promise<{ id: string; token: string; expiraEm: string }> {
  const [jaMembro] = await db
    .select({ uid: t.usuarios.uidExterno })
    .from(t.membros)
    .innerJoin(t.usuarios, eq(t.usuarios.id, t.membros.usuarioId))
    .where(and(eq(t.usuarios.email, e.email), consultorioId ? eq(t.membros.consultorioId, consultorioId) : undefined));
  if (jaMembro?.uid) throw new ErroDominio(409, "Essa pessoa já faz parte do consultório.");
  // Um convite por e-mail: o novo cancela o anterior.
  await db.delete(t.convites).where(and(eq(t.convites.email, e.email), isNull(t.convites.aceitoEm), consultorioId ? eq(t.convites.consultorioId, consultorioId) : undefined));
  const token = randomBytes(32).toString("base64url");
  const id = novoId("cv");
  const expiraEm = new Date(Date.now() + DIAS_CONVITE * 86_400_000).toISOString();
  await db.insert(t.convites).values({ id, ...e, tokenHash: hash(token), expiraEm, criadoPor, ...(consultorioId ? { consultorioId } : {}) });
  return { id, token, expiraEm };
}

export async function listarConvites(db: Db): Promise<Convite[]> {
  return db
    .select({ id: t.convites.id, email: t.convites.email, papel: t.convites.papel, expiraEm: t.convites.expiraEm, criadoEm: t.convites.criadoEm })
    .from(t.convites)
    .where(and(isNull(t.convites.aceitoEm), gt(t.convites.expiraEm, new Date().toISOString())))
    .orderBy(desc(t.convites.criadoEm), asc(t.convites.id));
}

export async function cancelarConvite(db: Db, id: string) {
  const r = await db.delete(t.convites).where(and(eq(t.convites.id, id), isNull(t.convites.aceitoEm))).returning({ id: t.convites.id });
  if (!r.length) throw new ErroDominio(404, "Convite não encontrado.");
}

const valido = (token: string) => and(eq(t.convites.tokenHash, hash(token)), isNull(t.convites.aceitoEm), gt(t.convites.expiraEm, new Date().toISOString()));

export async function abrirConvite(dono: Db, token: string): Promise<ConviteAberto> {
  const [c] = await dono
    .select({ email: t.convites.email, papel: t.convites.papel, consultorio: t.consultorios.nome })
    .from(t.convites)
    .innerJoin(t.consultorios, eq(t.consultorios.id, t.convites.consultorioId))
    .where(valido(token));
  if (!c) throw new ErroDominio(404, CONVITE_INVALIDO);
  return c;
}

/** Liga a conta que entrou ao consultório do convite. O e-mail da conta tem de ser o convidado. */
export async function aceitarConvite(dono: Db, i: Identidade, token: string, nomeInformado?: string): Promise<void> {
  await dono.transaction(async (tx) => {
    // "for update": dois cliques ao mesmo tempo não usam o convite duas vezes.
    const [c] = await tx.select().from(t.convites).where(valido(token)).for("update");
    if (!c) throw new ErroDominio(404, CONVITE_INVALIDO);
    if (c.email !== i.email) throw new ErroDominio(403, "Este convite é para outro e-mail. Entre com a conta convidada.");
    const nome = nomeInformado || i.nome || i.email.split("@")[0]!;

    let [u] = await tx.select().from(t.usuarios).where(eq(t.usuarios.uidExterno, i.uid));
    const [mesmoEmail] = await tx.select().from(t.usuarios).where(eq(t.usuarios.email, i.email));
    if (!u && mesmoEmail) {
      // A conta de login foi refeita: só religa se o e-mail estiver comprovado.
      if (!i.emailVerificado) throw new ErroDominio(409, "Já existe uma pessoa com este e-mail. Confirme o e-mail da conta (ou entre com o Google) e abra o convite de novo.");
      [u] = await tx.update(t.usuarios).set({ uidExterno: i.uid }).where(eq(t.usuarios.id, mesmoEmail.id)).returning();
    }
    if (!u && c.papel === "dono") {
      // O dono da versão local ainda não tem login: assume o registro dele, com o histórico.
      const [local] = await tx
        .select({ id: t.usuarios.id })
        .from(t.membros)
        .innerJoin(t.usuarios, eq(t.usuarios.id, t.membros.usuarioId))
        .where(and(eq(t.membros.consultorioId, c.consultorioId), eq(t.membros.papel, "dono"), isNull(t.usuarios.uidExterno)));
      if (local) [u] = await tx.update(t.usuarios).set({ uidExterno: i.uid, email: i.email, nome }).where(eq(t.usuarios.id, local.id)).returning();
    }
    u ??= (await tx.insert(t.usuarios).values({ id: novoId("u"), uidExterno: i.uid, email: i.email, nome }).returning())[0]!;
    await tx
      .insert(t.membros)
      .values({ consultorioId: c.consultorioId, usuarioId: u.id, papel: c.papel })
      .onConflictDoUpdate({ target: [t.membros.consultorioId, t.membros.usuarioId], set: { papel: c.papel } });
    await tx.update(t.convites).set({ aceitoEm: new Date().toISOString() }).where(eq(t.convites.id, c.id));
  });
}

// ── Pessoas do consultório ───────────────────────────────────

export async function listarMembros(db: Db, ctx: Contexto): Promise<Membro[]> {
  const linhas = await db
    .select({ usuarioId: t.usuarios.id, nome: t.usuarios.nome, email: t.usuarios.email, papel: t.membros.papel })
    .from(t.membros)
    .innerJoin(t.usuarios, eq(t.usuarios.id, t.membros.usuarioId))
    .orderBy(asc(t.membros.criadoEm), asc(t.usuarios.id));
  return linhas.map((m) => ({ ...m, voce: m.usuarioId === ctx.usuarioId }));
}

/** Tira a pessoa do consultório. O que ela registrou fica. */
export async function removerMembro(db: Db, ctx: Contexto, usuarioId: string) {
  if (usuarioId === ctx.usuarioId) throw new ErroDominio(409, "Você não pode remover a si mesmo.");
  // Só o dono remove, e nunca a si: sempre sobra um dono.
  const r = await db.delete(t.membros).where(eq(t.membros.usuarioId, usuarioId)).returning({ id: t.membros.usuarioId });
  if (!r.length) throw new ErroDominio(404, "Pessoa não encontrada.");
  await db.delete(t.integracoesGoogle).where(eq(t.integracoesGoogle.usuarioId, usuarioId));
}

// ── Preferências ─────────────────────────────────────────────

export async function lerPreferencias(db: Db, usuarioId: string): Promise<PreferenciasParciais> {
  const [p] = await db.select({ dados: t.preferencias.dados }).from(t.preferencias).where(eq(t.preferencias.usuarioId, usuarioId));
  // Campo a campo: um valor que deixou de existir não derruba os outros.
  const validos = Object.entries(preferenciasSchema.shape).flatMap(([k, s]) => {
    const r = s.safeParse(p?.dados[k]);
    return r.success ? [[k, r.data]] : [];
  });
  return Object.fromEntries(validos) as PreferenciasParciais;
}

export async function salvarPreferencias(db: Db, usuarioId: string, mudanca: PreferenciasParciais) {
  const dados = { ...(await lerPreferencias(db, usuarioId)), ...mudanca };
  await db.insert(t.preferencias).values({ usuarioId, dados }).onConflictDoUpdate({ target: [t.preferencias.consultorioId, t.preferencias.usuarioId], set: { dados } });
}
