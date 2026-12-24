/**
 * Cliente da API. Com login, toda chamada leva o ID token; na versão local, o cabeçalho
 * x-consultorio (a API recusa sem ele: é o que impede outros sites de chamá-la).
 */
import { LIMITE_PAGINA, type CodigoAcesso, type Pagina } from "@consultorio/shared";

export class ErroApi extends Error {
  constructor(
    public status: number,
    mensagem: string,
    /** Recusa de acesso: o que fazer em seguida. */
    public codigo?: CodigoAcesso,
  ) {
    super(mensagem);
  }
}

let lerToken: (() => Promise<string | null>) | null = null;
let recusou: (() => void) | null = null;

/** Liga o login: daqui em diante as chamadas levam o token. */
export const usarToken = (ler: () => Promise<string | null>) => {
  lerToken = ler;
};
/** Chamado quando a API não aceita mais a sessão (vencida ou sem acesso). */
export const aoRecusar = (fn: (() => void) | null) => {
  recusou = fn;
};

async function cabecalhos(): Promise<Record<string, string>> {
  if (!lerToken) return { "x-consultorio": "1" };
  const token = await lerToken();
  return token ? { authorization: `Bearer ${token}` } : {};
}

async function erroDe(r: Response): Promise<ErroApi> {
  const { erro, codigo } = (await r.json().catch(() => ({}))) as { erro?: string; codigo?: CodigoAcesso };
  if (codigo) recusou?.();
  return new ErroApi(r.status, erro ?? `Erro ${r.status}`, codigo);
}

export async function api<T = { ok: true }>(metodo: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", rota: string, corpo?: unknown): Promise<T> {
  let r: Response;
  try {
    r = await fetch(`/api${rota}`, {
      method: metodo,
      headers: { ...(await cabecalhos()), ...(corpo !== undefined ? { "content-type": "application/json" } : {}) },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
    });
  } catch {
    throw new ErroApi(0, "Não consegui falar com a API local. Ela está rodando (pnpm dev)?");
  }
  if (!r.ok) throw await erroDe(r);
  return (await r.json().catch(() => ({}))) as T;
}

/** Lista paginada, inteira: as telas somam saldo e finanças sobre todo o histórico. */
export async function apiTodas<T>(rota: string): Promise<T[]> {
  const todos: T[] = [];
  let cursor: string | null = null;
  do {
    const p: Pagina<T> = await api<Pagina<T>>("GET", `${rota}?limite=${LIMITE_PAGINA}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`);
    todos.push(...p.itens);
    cursor = p.proximo;
  } while (cursor);
  return todos;
}

/** Baixa um arquivo da API (ex.: PDF) e oferece para salvar. */
export async function baixar(rota: string, nomeArquivo: string): Promise<void> {
  const r = await fetch(`/api${rota}`, { headers: await cabecalhos() });
  if (!r.ok) throw await erroDe(r);
  const url = URL.createObjectURL(await r.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = nomeArquivo;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
