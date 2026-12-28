import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";
import { exportJWK, generateKeyPair, SignJWT, UnsecuredJWT, createLocalJWKSet, type JWTVerifyGetKey } from "jose";
import * as t from "./db/schema";
import { lerLogin } from "./infra/config";
import type { Db } from "./db/conexao";

process.env.DATABASE_URL = "pglite:memoria";
process.env.FIREBASE_PROJETO = "demo-teste";
process.env.FIREBASE_AUTH_EMULATOR_HOST = "127.0.0.1:9099";
const { app } = await import("./app");
const { bancoAtual, fecharBanco } = await import("./estado");
const { verificarToken } = await import("./acesso");

const agoraS = () => Math.floor(Date.now() / 1000);
const conteudo = (uid: string, email: string, extra: Record<string, unknown> = {}) => ({ email, email_verified: false, auth_time: agoraS(), firebase: { sign_in_provider: "password" }, sub: uid, ...extra });
const tokenDe = (uid: string, email = `${uid}@exemplo.com`, extra = {}) =>
  new UnsecuredJWT(conteudo(uid, email, extra)).setIssuedAt().setExpirationTime("1h").setAudience("demo-teste").setIssuer("https://securetoken.google.com/demo-teste").encode();

async function req(metodo: string, rota: string, token: string | null, corpo?: unknown, api: typeof app = app, host = "127.0.0.1:8787") {
  const r = await api.request(`/api${rota}`, {
    method: metodo,
    headers: { host, "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: corpo === undefined ? undefined : JSON.stringify(corpo),
  });
  return { status: r.status, json: (await r.json()) as any };
}

let db: Db;
const dona = tokenDe("ana");
const paciente = { nome: "Paciente Teste", apelido: "P.T.", origem: "particular", modalidade: "online", status: "ativo", inicioEm: "2026-11-01", fuso: "America/Sao_Paulo" };

/** Convida pelo token da dona e aceita com a conta nova. */
async function entrar(uid: string, papel: string) {
  const c = await req("POST", "/convites", dona, { email: `${uid}@exemplo.com`, papel });
  expect(c.status).toBe(200);
  expect((await req("POST", "/convites/aceitar", tokenDe(uid), { token: c.json.token, nome: uid })).status).toBe(200);
  return tokenDe(uid);
}

beforeAll(async () => {
  db = (await bancoAtual()).db;
  const { criarConvite } = await import("./acesso");
  const { token } = await criarConvite(db, { email: "ana@exemplo.com", papel: "dono" }, null, "cons_local");
  expect((await req("POST", "/convites/aceitar", dona, { token, nome: "Ana" })).status).toBe(200);
});
afterAll(() => fecharBanco());

describe("token", () => {
  const login = { projeto: "p1", chave: "k", dominio: "d", emulador: null };
  let chaves: JWTVerifyGetKey;
  let privada: CryptoKey;
  let outra: CryptoKey;
  beforeAll(async () => {
    const par = await generateKeyPair("RS256");
    privada = par.privateKey;
    outra = (await generateKeyPair("RS256")).privateKey;
    chaves = createLocalJWKSet({ keys: [{ ...(await exportJWK(par.publicKey)), kid: "1", alg: "RS256" }] });
  });
  const assinar = (o: { aud?: string; iss?: string; exp?: string | number; extra?: Record<string, unknown>; chave?: CryptoKey } = {}) =>
    new SignJWT(conteudo("u1", "Ana@Exemplo.com", o.extra))
      .setProtectedHeader({ alg: "RS256", kid: "1" })
      .setIssuedAt()
      .setExpirationTime(o.exp ?? "1h")
      .setAudience(o.aud ?? "p1")
      .setIssuer(o.iss ?? "https://securetoken.google.com/p1")
      .sign(o.chave ?? privada);

  it("aceita o token assinado do projeto", async () => {
    expect(await verificarToken(await assinar(), login, chaves)).toEqual({ uid: "u1", email: "ana@exemplo.com", emailVerificado: false, nome: null });
  });

  it("recusa outro projeto, outro emissor, vencido, outra chave, sem assinatura e sessão longa", async () => {
    const ruins = [
      await assinar({ aud: "p2" }),
      await assinar({ iss: "https://securetoken.google.com/p2" }),
      await assinar({ exp: agoraS() - 10 }),
      await assinar({ chave: outra }),
      await assinar({ extra: { auth_time: agoraS() - 13 * 3600 } }),
      new UnsecuredJWT(conteudo("u1", "a@b.co")).setIssuedAt().setExpirationTime("1h").setAudience("p1").setIssuer("https://securetoken.google.com/p1").encode(),
      "lixo",
    ];
    for (const x of ruins) await expect(verificarToken(x, login, chaves)).rejects.toMatchObject({ status: 401, codigo: "entrar" });
  });

  it("sem conseguir as chaves do Google, é 503 e não 401", async () => {
    await expect(verificarToken(await assinar(), login, async () => { throw new TypeError("fetch failed"); })).rejects.toMatchObject({ status: 503 });
  });

});

describe("configuração do login", () => {
  it("o emulador só vale nesta máquina, com projeto demo-", () => {
    expect(lerLogin({})).toBeNull();
    expect(lerLogin({ FIREBASE_PROJETO: "p", FIREBASE_CHAVE: "k" })).toEqual({ projeto: "p", chave: "k", dominio: "p.firebaseapp.com", emulador: null });
    const emu = { FIREBASE_PROJETO: "demo-x", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099" };
    expect(lerLogin(emu)?.emulador).toBe("127.0.0.1:9099");
    for (const ruim of [{ ...emu, FIREBASE_PROJETO: "consultorio-prd" }, { ...emu, CONSULTORIO_CONTAINER: "1" }, { ...emu, FIREBASE_AUTH_EMULATOR_HOST: "10.0.0.1:9099" }, { K_SERVICE: "api" }, { FIREBASE_PROJETO: "p" }]) {
      expect(() => lerLogin(ruim)).toThrow();
    }
  });
});

describe("API com login", () => {
  it("sem token ou com token ruim: 401; o cabeçalho da versão local não abre nada", async () => {
    expect(await req("GET", "/pacientes", null)).toMatchObject({ status: 401, json: { codigo: "entrar" } });
    expect((await req("GET", "/pacientes", "lixo")).status).toBe(401);
    const r = await app.request("/api/pacientes", { headers: { host: "127.0.0.1", "x-consultorio": "1" } });
    expect(r.status).toBe(401);
    expect((await req("GET", "/acesso", null)).json).toMatchObject({ modo: "login", emulador: "http://127.0.0.1:9099" });
  });

  it("quem não é membro fica sem acesso", async () => {
    expect(await req("GET", "/sessao", tokenDe("estranha"))).toMatchObject({ status: 403, json: { codigo: "sem_acesso" } });
  });

  it("o primeiro dono assume o usuário da versão local", async () => {
    expect((await req("GET", "/sessao", dona)).json).toEqual({ usuario: { id: "u_local", nome: "Ana", email: "ana@exemplo.com" }, consultorio: { id: "cons_local", nome: "Meu consultório" }, papel: "dono" });
  });

  it("convite: só para o e-mail convidado, uma vez e no prazo; o banco guarda só o hash", async () => {
    const { json } = await req("POST", "/convites", dona, { email: " Bia@Exemplo.com ", papel: "profissional" });
    expect((await req("POST", "/convites/abrir", null, { token: json.token })).json).toEqual({ email: "bia@exemplo.com", papel: "profissional", consultorio: "Meu consultório" });
    expect(JSON.stringify(await db.select().from(t.convites))).not.toContain(json.token);
    expect(JSON.stringify((await req("GET", "/convites", dona)).json)).not.toMatch(/token/i);

    expect((await req("POST", "/convites/aceitar", tokenDe("intrusa"), { token: json.token })).status).toBe(403);
    expect((await req("POST", "/convites/aceitar", null, { token: json.token })).status).toBe(401);
    const dois = await Promise.all([1, 2].map(() => req("POST", "/convites/aceitar", tokenDe("bia"), { token: json.token })));
    expect(dois.map((x) => x.status).sort()).toEqual([200, 404]);
    expect((await req("GET", "/sessao", tokenDe("bia"))).json.papel).toBe("profissional");

    const vencido = (await req("POST", "/convites", dona, { email: "caio@exemplo.com", papel: "suporte" })).json;
    await db.update(t.convites).set({ expiraEm: "2020-01-01T00:00:00.000Z" }).where(eq(t.convites.id, vencido.id));
    expect((await req("POST", "/convites/abrir", null, { token: vencido.token })).status).toBe(404);
    expect((await req("POST", "/convites/aceitar", tokenDe("caio"), { token: vencido.token })).status).toBe(404);
  });

  it("convidar de novo cancela o link anterior", async () => {
    const a = (await req("POST", "/convites", dona, { email: "dora@exemplo.com", papel: "suporte" })).json;
    const b = (await req("POST", "/convites", dona, { email: "dora@exemplo.com", papel: "suporte" })).json;
    expect((await req("POST", "/convites/abrir", null, { token: a.token })).status).toBe(404);
    expect((await req("DELETE", `/convites/${b.id}`, dona)).status).toBe(200);
    expect((await req("POST", "/convites/abrir", null, { token: b.token })).status).toBe(404);
  });

  it("conta nova com e-mail de outra pessoa não a assume sem e-mail comprovado", async () => {
    await entrar("eva", "profissional");
    await db.insert(t.consultorios).values({ id: "cons_b", nome: "B", fuso: "America/Sao_Paulo" });
    const { criarConvite } = await import("./acesso");
    const { token } = await criarConvite(db, { email: "eva@exemplo.com", papel: "suporte" }, null, "cons_b");
    expect((await req("POST", "/convites/aceitar", tokenDe("eva-falsa", "eva@exemplo.com"), { token })).status).toBe(409);
    expect((await req("GET", "/sessao", tokenDe("eva-falsa", "eva@exemplo.com"))).status).toBe(403);
  });

  it("papéis: profissional não administra; suporte só consulta e não lê o que é clínico", async () => {
    const prof = await entrar("fabi", "profissional");
    const sup = await entrar("gil", "suporte");
    const { id } = (await req("POST", "/pacientes", prof, paciente)).json;
    expect((await req("POST", "/notas", prof, { pacienteId: id, texto: "nota" })).status).toBe(200);
    expect((await req("POST", "/acessos", prof, { acao: "abriu_ficha", pacienteId: id })).status).toBe(200);
    for (const [m, r, c] of [["GET", "/convites"], ["POST", "/convites", { email: "x@exemplo.com", papel: "dono" }], ["GET", "/membros"], ["DELETE", "/membros/u_local"], ["GET", "/acessos"], ["GET", "/backup"], ["DELETE", `/pacientes/${id}`]] as const) {
      expect((await req(m, r, prof, c)).status, `profissional ${m} ${r}`).toBe(403);
    }
    expect((await req("GET", "/pacientes", sup)).status).toBe(200);
    for (const [m, r, c] of [["GET", "/notas"], ["GET", "/busca?q=nota"], ["PATCH", `/pacientes/${id}`, { nome: "Outro" }], ["POST", "/cotacoes/atualizar"], ["POST", "/feriados", { data: "2026-12-25", descricao: "Natal" }]] as const) {
      expect((await req(m, r, sup, c)).status, `suporte ${m} ${r}`).toBe(403);
    }
    const semRegistro = (await req("POST", "/pacientes", prof, { ...paciente, status: "interrompido" })).json.id;
    expect((await req("DELETE", `/pacientes/${semRegistro}`, dona)).status).toBe(200);
  });

  it("tirar alguém vale na hora; o registro de acesso continua", async () => {
    const h = await entrar("hugo", "profissional");
    const { id } = (await req("POST", "/pacientes", h, paciente)).json;
    await req("POST", "/acessos", h, { acao: "abriu_ficha", pacienteId: id });
    const m = (await req("GET", "/membros", dona)).json;
    expect(m.find((x: any) => x.voce).nome).toBe("Ana");
    expect((await req("DELETE", "/membros/u_local", dona)).status).toBe(409);
    expect((await req("DELETE", `/membros/${m.find((x: any) => x.nome === "hugo").usuarioId}`, dona)).status).toBe(200);
    expect(await req("GET", "/pacientes", h)).toMatchObject({ status: 403, json: { codigo: "sem_acesso" } });
    expect((await req("GET", "/acessos", dona)).json.find((a: any) => a.pacienteId === id).usuario).toBe("Pessoa removida");
  });

  it("dona de outro consultório não vê nem mexe em nada deste", async () => {
    const { criarConvite } = await import("./acesso");
    await db.insert(t.consultorios).values({ id: "cons_c", nome: "C", fuso: "America/Sao_Paulo" });
    const { token } = await criarConvite(db, { email: "ivo@exemplo.com", papel: "dono" }, null, "cons_c");
    const ivo = tokenDe("ivo");
    expect((await req("POST", "/convites/aceitar", ivo, { token })).status).toBe(200);
    const p = (await req("POST", "/pacientes", dona, paciente)).json.id;
    const cv = (await req("POST", "/convites", dona, { email: "zeca@exemplo.com", papel: "suporte" })).json.id;
    expect((await req("GET", "/pacientes", ivo)).json).toEqual([]);
    expect((await req("GET", "/membros", ivo)).json.map((x: any) => x.email)).toEqual(["ivo@exemplo.com"]);
    expect((await req("GET", "/convites", ivo)).json).toEqual([]);
    for (const r of [`/pacientes/${p}`, `/convites/${cv}`, "/membros/u_local"]) expect((await req("DELETE", r, ivo)).status, r).toBe(404);
    expect((await req("GET", "/sessao", dona)).status).toBe(200);
  });

  it("preferências são de cada pessoa e guardam só o que mudou", async () => {
    const j = await entrar("julia", "suporte");
    expect((await req("GET", "/preferencias", dona)).json).toEqual({});
    expect((await req("PATCH", "/preferencias", dona, { tema: "escuro" })).status).toBe(200);
    expect((await req("PATCH", "/preferencias", dona, { modoDiscreto: true })).status).toBe(200);
    expect((await req("PATCH", "/preferencias", j, { tema: "claro" })).status).toBe(200);
    expect((await req("GET", "/preferencias", dona)).json).toEqual({ tema: "escuro", modoDiscreto: true });
    expect((await req("GET", "/preferencias", j)).json).toEqual({ tema: "claro" });
    expect((await req("PATCH", "/preferencias", dona, { tema: "roxo" })).status).toBe(400);
    // Valor antigo que não existe mais: some, sem derrubar o resto.
    await db.execute(sql`update preferencias set dados = dados || '{"tema":"sepia"}' where usuario_id = 'u_local'`);
    expect((await req("GET", "/preferencias", dona)).json).toEqual({ modoDiscreto: true });
  });

  it("quem insiste com token ruim é barrado, sem atrapalhar quem entrou", async () => {
    let ultimo = 0;
    for (let i = 0; i < 70 && ultimo !== 429; i++) ultimo = (await req("GET", "/pacientes", "lixo")).status;
    expect(ultimo).toBe(429);
    expect((await req("GET", "/sessao", dona)).status).toBe(200);
  });
});

describe("na nuvem", () => {
  it("atende outro Host, recusa token sem assinatura e não oferece o que é da versão local", async () => {
    vi.resetModules();
    vi.stubEnv("FIREBASE_AUTH_EMULATOR_HOST", "");
    vi.stubEnv("FIREBASE_CHAVE", "chave");
    const { app: nuvem } = await import("./app");
    const pedir = (m: string, r: string, tk: string | null) => req(m, r, tk, undefined, nuvem as unknown as typeof app, "app.exemplo.com");
    expect(await pedir("GET", "/acesso", null)).toMatchObject({ status: 200, json: { modo: "login", emulador: null, teste: false } });
    expect((await pedir("GET", "/pacientes", dona)).status).toBe(401);
    expect((await pedir("POST", "/dados-ficticios", dona)).status).toBe(403);
    expect((await pedir("GET", "/backup", dona)).status).toBe(403);
    expect((await req("GET", "/acesso", null, undefined, app, "app.exemplo.com")).status).toBe(403);
    vi.unstubAllEnvs();
  });
});
