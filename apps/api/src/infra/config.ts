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
 *   CONSULTORIO_AGORA     fixa o relógio (testes)
 *
 * SIGILO: fora do container, o servidor só escuta no loopback e só fala com um banco da
 * própria máquina (regra do CLAUDE.md até a Fase 6.3).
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

export function pastaDados(env: NodeJS.ProcessEnv = process.env): string {
  return path.resolve(env.CONSULTORIO_DADOS || path.resolve(import.meta.dirname, "../../../../data"));
}
