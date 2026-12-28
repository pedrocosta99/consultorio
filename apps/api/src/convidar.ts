/**
 * Cria um convite pela linha de comando. É assim que o primeiro dono entra:
 *
 *   pnpm convidar pessoa@exemplo.com            (dono)
 *   pnpm convidar pessoa@exemplo.com profissional
 *   pnpm convidar pessoa@exemplo.com --teste    (versão de teste: consultório próprio, com dados fictícios)
 *
 * O link vale 7 dias, uma vez. CONSULTORIO_URL muda o endereço (padrão http://127.0.0.1:5173).
 */
import { conviteEntradaSchema } from "@consultorio/shared";
import { criarConvite } from "./acesso";
import { abrirBanco } from "./db/conexao";
import { convidarParaTeste } from "./convidarTeste";
import { ambienteDeTeste, urlBanco } from "./infra/config";
import { agora } from "./infra/relogio";
import { CONSULTORIO_LOCAL, ErroDominio } from "./servico";

const paraTeste = process.argv[3] === "--teste";
const entrada = conviteEntradaSchema.safeParse({ email: process.argv[2] ?? "", papel: paraTeste ? "dono" : (process.argv[3] ?? "dono") });
if (!entrada.success) {
  console.error("Uso: pnpm convidar <e-mail> [dono|profissional|suporte|--teste]");
  process.exit(1);
}
if (paraTeste !== ambienteDeTeste()) {
  // Nem dados fictícios num banco de verdade, nem duas pessoas no mesmo consultório de teste.
  console.error("Na versão de teste (CONSULTORIO_AMBIENTE=teste) o convite leva --teste; fora dela, não.");
  process.exit(1);
}
const b = await abrirBanco(urlBanco());
try {
  const { token } = paraTeste ? await convidarParaTeste(b.db, entrada.data.email, agora()) : await criarConvite(b.db, entrada.data, null, CONSULTORIO_LOCAL);
  console.log(`Convite (${entrada.data.papel}). Abra este link para criar o acesso:\n\n  ${process.env.CONSULTORIO_URL ?? "http://127.0.0.1:5173"}/convite/${token}\n`);
} catch (e) {
  console.error(e instanceof ErroDominio ? e.message : "Não foi possível criar o convite.");
  process.exitCode = 1;
} finally {
  await b.fechar();
}
