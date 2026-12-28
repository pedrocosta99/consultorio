/**
 * Versão de teste online: cada pessoa convidada ganha um consultório só dela, já com os dados
 * fictícios. Roda como dono das tabelas, pela linha de comando (`pnpm convidar <e-mail> --teste`).
 */
import { and, desc, eq, isNull, ne } from "drizzle-orm";
import { criarConvite } from "./acesso";
import { noConsultorio, type Db } from "./db/conexao";
import * as t from "./db/schema";
import { semearFicticio } from "./seed";
import { CONSULTORIO_LOCAL, ErroDominio, garantirSessoes, novoId } from "./servico";
import { FUSO_CONSULTORIO } from "@consultorio/shared";

export async function convidarParaTeste(dono: Db, email: string, agora: Date): Promise<{ token: string; consultorioId: string }> {
  const [membro] = await dono
    .select({ id: t.membros.consultorioId })
    .from(t.membros)
    .innerJoin(t.usuarios, eq(t.usuarios.id, t.membros.usuarioId))
    .where(eq(t.usuarios.email, email));
  if (membro) throw new ErroDominio(409, "Essa pessoa já tem um consultório: é só entrar com a conta dela.");

  // Convite perdido ou vencido: o link novo leva ao mesmo consultório.
  const [anterior] = await dono
    .select({ id: t.convites.consultorioId })
    .from(t.convites)
    .where(and(eq(t.convites.email, email), eq(t.convites.papel, "dono"), isNull(t.convites.aceitoEm), ne(t.convites.consultorioId, CONSULTORIO_LOCAL)))
    .orderBy(desc(t.convites.criadoEm))
    .limit(1);
  const consultorioId = anterior?.id ?? novoId("cons");
  if (!anterior) await dono.insert(t.consultorios).values({ id: consultorioId, nome: "Consultório de teste", fuso: FUSO_CONSULTORIO });
  try {
    if (!anterior) {
      await noConsultorio(dono, consultorioId, async (tx) => {
        await semearFicticio(tx, agora, consultorioId);
        await garantirSessoes(tx, agora);
      });
    }
    const { token } = await criarConvite(dono, { email, papel: "dono" }, null, consultorioId);
    return { token, consultorioId };
  } catch (e) {
    // Sem convite, o consultório recém-criado não serve a ninguém.
    if (!anterior) await dono.delete(t.consultorios).where(eq(t.consultorios.id, consultorioId));
    throw e;
  }
}
