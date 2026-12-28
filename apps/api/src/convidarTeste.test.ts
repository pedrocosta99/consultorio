import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { aceitarConvite, abrirConvite, contextoDe } from "./acesso";
import { convidarParaTeste } from "./convidarTeste";
import { abrirBanco, noConsultorio, type Banco } from "./db/conexao";
import * as t from "./db/schema";
import { contarPacientes } from "./estado";
import { semearFicticio } from "./seed";
import { CONSULTORIO_LOCAL, moedasAtivas } from "./servico";

const AGORA = new Date("2026-11-04T17:30:00.000Z");
const conta = (uid: string) => ({ uid, email: `${uid}@exemplo.com`, emailVerificado: false, nome: null });

describe("convite da versão de teste", () => {
  let b: Banco;
  beforeAll(async () => void (b = await abrirBanco("pglite:memoria")));
  afterAll(() => b.fechar());

  it("cada pessoa ganha um consultório com dados fictícios, e uma não vê a outra", async () => {
    // O consultório local também com fictícios: os ids não podem bater.
    await noConsultorio(b.db, CONSULTORIO_LOCAL, (tx) => semearFicticio(tx, AGORA));
    const ids: string[] = [];
    for (const uid of ["bia", "caio"]) {
      const { token, consultorioId } = await convidarParaTeste(b.db, `${uid}@exemplo.com`, AGORA);
      expect(await abrirConvite(b.db, token)).toMatchObject({ papel: "dono", consultorio: "Consultório de teste" });
      await aceitarConvite(b.db, conta(uid), token);
      expect(await contextoDe(b.db, conta(uid))).toMatchObject({ consultorioId, papel: "dono" });
      ids.push(consultorioId);
    }
    expect(new Set([...ids, CONSULTORIO_LOCAL]).size).toBe(3);
    const [bia, caio] = ids as [string, string];
    expect(await noConsultorio(b.db, bia, contarPacientes)).toBe(8);
    expect(await noConsultorio(b.db, bia, (tx) => moedasAtivas(tx, bia))).toContain("EUR");
    await noConsultorio(b.db, bia, async (tx) => {
      const [p] = await tx.select().from(t.pacientes).limit(1);
      await tx.delete(t.pacientes).where(eq(t.pacientes.id, p!.id));
      expect(await tx.select().from(t.pacientes).where(eq(t.pacientes.consultorioId, caio))).toEqual([]);
    });
    expect(await noConsultorio(b.db, bia, contarPacientes)).toBe(7);
    expect(await noConsultorio(b.db, caio, contarPacientes)).toBe(8);
  });

  it("convite perdido: o novo leva ao mesmo consultório; quem já entrou não ganha outro", async () => {
    const um = await convidarParaTeste(b.db, "duda@exemplo.com", AGORA);
    const dois = await convidarParaTeste(b.db, "duda@exemplo.com", AGORA);
    expect(dois.consultorioId).toBe(um.consultorioId);
    await expect(abrirConvite(b.db, um.token)).rejects.toMatchObject({ status: 404 });
    await expect(convidarParaTeste(b.db, "bia@exemplo.com", AGORA)).rejects.toMatchObject({ status: 409 });
  });
});
