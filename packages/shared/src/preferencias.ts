/** Preferências de cada pessoa (aparência e fusos). Com login, ficam no servidor. */
import { z } from "zod";
import { moedaSchema } from "./money";

export const TEMAS = ["claro", "escuro", "sistema"] as const;
export type Tema = (typeof TEMAS)[number];
export const TAMANHOS_TEXTO = ["normal", "grande", "maior"] as const;
export type TamanhoTexto = (typeof TAMANHOS_TEXTO)[number];

export const preferenciasSchema = z.object({
  tema: z.enum(TEMAS),
  /** Fuso em que a agenda é exibida. */
  fusoPrincipal: z.string().min(1).max(64),
  /** Segundo fuso mostrado ao lado (null = desligado). */
  fusoSecundario: z.string().min(1).max(64).nullable(),
  /** Mostra só iniciais/pseudônimo dos pacientes em toda a interface. */
  modoDiscreto: z.boolean(),
  /** Id de uma paleta de `lib/paletas.ts` (web), ou "personalizada". */
  paleta: z.string().min(1).max(40),
  /** Usado quando `paleta` é "personalizada". */
  corPersonalizada: z.object({ matiz: z.number(), croma: z.number() }),
  tamanhoTexto: z.enum(TAMANHOS_TEXTO),
  /** A pessoa dispensou os primeiros passos do Painel. */
  guiaDispensado: z.boolean(),
  /**
   * Finanças: "separada" mostra cada moeda à parte (sem somar); uma moeda converte
   * tudo para ela na exibição, pela cotação do dia de cada movimento.
   */
  moedaExibicao: z.union([z.literal("separada"), moedaSchema]),
});
export type Preferencias = z.infer<typeof preferenciasSchema>;

/** O que está guardado (ou o que mudou): só os campos já escolhidos. */
export const preferenciasParciaisSchema = preferenciasSchema.partial().meta({ id: "Preferencias" });
export type PreferenciasParciais = z.infer<typeof preferenciasParciaisSchema>;
