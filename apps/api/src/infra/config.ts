/**
 * Configuração da API por variáveis de ambiente (as mesmas local, em Docker e, depois,
 * no Cloud Run).
 *
 *   HOST                  endereço de escuta (padrão 127.0.0.1)
 *   PORT / API_PORT       porta (Cloud Run define PORT; padrão 8787)
 *   DATABASE_URL          banco (padrão: o Postgres do compose.yaml; ver db/conexao.ts)
 *   CONSULTORIO_DADOS     pasta das cópias feitas antes de importar (padrão data/)
 *   CONSULTORIO_WEB       pasta do web compilado: se definida, a API também serve o web
 *   CONSULTORIO_CONTAINER "1" dentro do container: única situação em que HOST e o banco podem
 *                         não ser loopback (o container só é publicado em 127.0.0.1)
 *   FIREBASE_PROJETO      liga o login (projeto do Identity Platform). Sem ela, o app abre direto
 *   FIREBASE_CHAVE        chave web do Firebase (pública)
 *   FIREBASE_DOMINIO      domínio do login (padrão <projeto>.firebaseapp.com)
 *   FIREBASE_AUTH_EMULATOR_HOST  emulador do Firebase Auth (desenvolvimento)
 *   CONSULTORIO_AMBIENTE  "teste": versão online só com dados fictícios (aviso na tela; convites com
 *                         consultório próprio; sem a fila do Google)
 *   CONSULTORIO_AGORA     fixa o relógio (testes)
 *
 * SIGILO: fora do container, o servidor só escuta no loopback e só fala com um banco da
 * própria máquina. Sem login, a API só atende chamadas para o loopback (ver app.ts).
 */
import path from "node:path";

const LOOPBACK = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);

/** Só para o Postgres local do compose.yaml, publicado apenas em 127.0.0.1. */
const BANCO_PADRAO = "postgres://consultorio:consultorio@127.0.0.1:5433/consultorio";

export interface Config {
  host: string;
  porta: number;
  web: string | null;
  container: boolean;
}

export function lerConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const container = env.CONSULTORIO_CONTAINER === "1";
  const host = env.HOST ?? "127.0.0.1";
  if (!LOOPBACK.has(host) && !container) {
    throw new Error(`HOST=${host} não é loopback. Fora do container a API só escuta em 127.0.0.1 (regra de sigilo).`);
  }
  const porta = Number(env.PORT ?? env.API_PORT ?? 8787);
  if (!Number.isInteger(porta) || porta <= 0 || porta > 65535) throw new Error(`Porta inválida: ${env.PORT ?? env.API_PORT}`);
  return { host, porta, web: env.CONSULTORIO_WEB || null, container };
}

export interface ConfigLogin {
  projeto: string;
  chave: string;
  dominio: string;
  /** "127.0.0.1:9099", ou null no Identity Platform de verdade. */
  emulador: string | null;
}

/** null = versão local, que abre direto. */
export function lerLogin(env: NodeJS.ProcessEnv = process.env): ConfigLogin | null {
  const projeto = env.FIREBASE_PROJETO;
  const emulador = env.FIREBASE_AUTH_EMULATOR_HOST || null;
  if (!projeto) {
    // No Cloud Run, esquecer a variável não pode virar um app aberto.
    if (env.K_SERVICE) throw new Error("Defina FIREBASE_PROJETO: na nuvem o app não roda sem login.");
    if (emulador) throw new Error("FIREBASE_AUTH_EMULATOR_HOST sem FIREBASE_PROJETO.");
    return null;
  }
  if (emulador) {
    // Os tokens do emulador não têm assinatura: qualquer um os inventa. Só nesta máquina.
    if (env.CONSULTORIO_CONTAINER === "1" || env.K_SERVICE) throw new Error("O emulador do Firebase não pode ser usado no container.");
    if (!LOOPBACK.has(emulador.replace(/:\d+$/, ""))) throw new Error("O emulador do Firebase precisa estar em 127.0.0.1.");
    if (!projeto.startsWith("demo-")) throw new Error('Com o emulador, o projeto precisa começar com "demo-".');
    return { projeto, chave: "emulador", dominio: "localhost", emulador };
  }
  if (!env.FIREBASE_CHAVE) throw new Error("Defina FIREBASE_CHAVE (chave web do projeto no Firebase).");
  return { projeto, chave: env.FIREBASE_CHAVE, dominio: env.FIREBASE_DOMINIO || `${projeto}.firebaseapp.com`, emulador: null };
}

/** Versão de teste online, só com dados fictícios. */
export function ambienteDeTeste(env: NodeJS.ProcessEnv = process.env): boolean {
  const a = env.CONSULTORIO_AMBIENTE;
  if (a && a !== "teste") throw new Error('CONSULTORIO_AMBIENTE só aceita "teste".');
  return a === "teste";
}

/** URL do banco. Fora do container, recusa um servidor que não seja desta máquina. */
export function urlBanco(env: NodeJS.ProcessEnv = process.env): string {
  const url = env.DATABASE_URL || BANCO_PADRAO;
  if (url.startsWith("pglite:")) return url;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    // Sem repetir o valor: ele pode ter senha.
    throw new Error("DATABASE_URL inválida.");
  }
  // O driver aceita o host também em "?host=" (é como se aponta para um socket Unix).
  const hosts = [u.hostname, ...u.searchParams.getAll("host")].filter((h) => h && !h.startsWith("/"));
  if (env.CONSULTORIO_CONTAINER !== "1" && hosts.some((h) => !LOOPBACK.has(h))) {
    throw new Error("DATABASE_URL aponta para outra máquina. Fora do container o banco só pode ser local (regra de sigilo).");
  }
  return url;
}

/**
 * Opções da conexão. Com um banco pela internet, o TLS com certificado conferido é obrigatório,
 * diga o que disser a URL, e o prazo é maior: um banco que dorme sem uso leva uns segundos para acordar.
 */
export function opcoesBanco(url: string): { connectionString: string; connectionTimeoutMillis: number; ssl?: { rejectUnauthorized: true } } {
  const u = new URL(url);
  // Nome sem ponto é da rede do Docker (o "db" do compose.yaml); "/…" é um socket Unix.
  const remoto = [u.hostname, ...u.searchParams.getAll("host")].some((h) => /[.:]/.test(h) && !h.startsWith("/") && !LOOPBACK.has(h) && h !== "host.docker.internal");
  if (!remoto) return { connectionString: url, connectionTimeoutMillis: 5_000 };
  // O que vem na URL venceria a opção abaixo.
  for (const p of [...u.searchParams.keys()]) if (/^(ssl.*|uselibpqcompat|channel_binding)$/i.test(p)) u.searchParams.delete(p);
  return { connectionString: u.toString(), connectionTimeoutMillis: 20_000, ssl: { rejectUnauthorized: true } };
}

export function pastaDados(env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env.CONSULTORIO_DADOS || path.resolve(import.meta.dirname, "../../../../data"));
}
