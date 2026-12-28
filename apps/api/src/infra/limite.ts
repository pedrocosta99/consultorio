/**
 * Limite de tentativas por janela de um minuto, em memória (vale por instância). A senha em si
 * é protegida pelo Identity Platform; aqui se barra quem insiste com token ou convite inválido.
 */
const JANELA_MS = 60_000;
const contagens = new Map<string, { inicio: number; n: number }>();

/** Conta uma tentativa; false = passou do limite nesta janela. */
export function dentroDoLimite(chave: string, maximo: number, agora = Date.now()): boolean {
  const c = contagens.get(chave);
  if (!c || agora - c.inicio >= JANELA_MS) {
    // Chaves vencidas saem aqui, para o mapa não crescer sem fim.
    if (contagens.size > 5_000) for (const [k, v] of contagens) if (agora - v.inicio >= JANELA_MS) contagens.delete(k);
    contagens.set(chave, { inicio: agora, n: 1 });
    return true;
  }
  c.n++;
  return c.n <= maximo;
}

/**
 * Endereço de quem chama. No Cloud Run a conexão vem sempre do Google, que acrescenta o endereço
 * real no FIM do X-Forwarded-For (o começo é o que o próprio cliente mandou, então não vale).
 */
export function enderecoDe(conexao: string | undefined, encaminhado: string | undefined, noCloudRun = !!process.env.K_SERVICE): string {
  const real = noCloudRun ? encaminhado?.split(",").at(-1)?.trim() : undefined;
  return real || conexao || "?";
}
