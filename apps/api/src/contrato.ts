/**
 * Peças do contrato da API: como declarar uma rota e como gerar o OpenAPI. Os schemas dos
 * dados ficam em `packages/shared` (os mesmos dos formulários); com `.meta({ id })` eles
 * viram componentes com nome no documento.
 */
import { createRoute, z, type OpenAPIHono } from "@hono/zod-openapi";
import { CODIGOS_ACESSO, LIMITE_PAGINA } from "@consultorio/shared";
import type { ZodObject, ZodType } from "zod";

const erroSchema = z.object({ erro: z.string(), codigo: z.enum(CODIGOS_ACESSO).optional().openapi({ description: "Nas recusas de acesso: entrar de novo ou conta sem consultório" }) }).meta({ id: "Erro" });
const erro = (description: string) => ({ description, content: { "application/json": { schema: erroSchema } } });
const ERROS = {
  400: erro("Dados inválidos"),
  401: erro("Sem login, ou login vencido"),
  403: erro("Sem permissão"),
  404: erro("Não encontrado"),
  409: erro("Conflito com o estado atual"),
  429: erro("Muitas tentativas"),
  500: erro("Erro interno"),
  503: erro("Banco fora do ar"),
};

const vazio = z.object({});
type Vazio = typeof vazio;

interface Definicao<P extends ZodObject, Q extends ZodObject, R extends ZodType> {
  tag: string;
  resumo: string;
  params?: P;
  query?: Q;
  resposta: R;
  obsoleta?: boolean;
  /** Não exige conta. */
  publica?: boolean;
}

/** Declara uma rota: método, caminho ("/sessoes/{id}"), o que entra e o que sai. */
export function rota<const M extends "get" | "post" | "patch" | "put" | "delete", const C extends string, R extends ZodType, P extends ZodObject = Vazio, Q extends ZodObject = Vazio>(
  metodo: M,
  caminho: C,
  d: Definicao<P, Q, R>,
) {
  return createRoute({
    method: metodo,
    path: caminho,
    tags: [d.tag],
    summary: d.resumo,
    ...(d.publica ? { security: [] } : {}),
    ...(d.obsoleta ? { deprecated: true } : {}),
    request: { params: (d.params ?? vazio) as P, query: (d.query ?? vazio) as Q },
    responses: { 200: { description: "OK", content: { "application/json": { schema: d.resposta } } }, ...ERROS },
  });
}

/** Como `rota`, com corpo JSON obrigatório. */
export function rotaComCorpo<const M extends "post" | "patch" | "put", const C extends string, B extends ZodType, R extends ZodType, P extends ZodObject = Vazio>(
  metodo: M,
  caminho: C,
  d: Omit<Definicao<P, Vazio, R>, "query"> & { corpo: B },
) {
  return createRoute({
    method: metodo,
    path: caminho,
    tags: [d.tag],
    summary: d.resumo,
    ...(d.publica ? { security: [] } : {}),
    request: { params: (d.params ?? vazio) as P, body: { required: true, content: { "application/json": { schema: d.corpo } } } },
    responses: { 200: { description: "OK", content: { "application/json": { schema: d.resposta } } }, ...ERROS },
  });
}

// ── Formatos comuns ──────────────────────────────────────────

export const comId = z.object({ id: z.string().min(1) });

export const feitoSchema = z.object({ ok: z.literal(true) }).meta({ id: "Feito" });
export const feito = { ok: true } as const;
/** Resposta de gravação com algo a mais (ex.: o id criado). */
export const comCampos = <S extends z.ZodRawShape>(campos: S) => z.object({ ok: z.literal(true), ...campos });

export const paginacao = z.object({
  pacienteId: z.string().min(1).optional().openapi({ description: "Só deste paciente" }),
  limite: z.coerce.number().int().min(1).max(LIMITE_PAGINA).default(200).openapi({ description: "Itens por página" }),
  cursor: z.string().min(1).optional().openapi({ description: "O `proximo` da página anterior" }),
});
export const paginaDe = <S extends ZodType>(item: S) =>
  z.object({ itens: z.array(item), proximo: z.string().nullable().openapi({ description: "Cursor da próxima página; null = acabou" }) });

export function pdf<const C extends string>(caminho: C, tag: string, resumo: string) {
  return createRoute({
    method: "get",
    path: caminho,
    tags: [tag],
    summary: resumo,
    request: { params: comId, query: z.object({ pessoais: z.enum(["0", "1"]).optional().openapi({ description: "1 = inclui anotações pessoais" }) }) },
    responses: { 200: { description: "PDF", content: { "application/pdf": { schema: z.string().openapi({ format: "binary" }) } } }, ...ERROS },
  });
}

// ── Documento ────────────────────────────────────────────────

/** Com login, o ID token do Firebase; na versão local, o cabeçalho próprio. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function documentoOpenApi(app: OpenAPIHono<any, any, any>) {
  const doc = app.getOpenAPI31Document({
    openapi: "3.1.0",
    info: { title: "Consultório", version: "1", description: "API do Consultório + Finanças. Valores em centavos (inteiro) com a moeda; instantes em ISO UTC; datas civis em yyyy-MM-dd." },
    security: [{ token: [] }, { cabecalho: [] }],
  });
  doc.components = { ...doc.components, securitySchemes: { token: { type: "http", scheme: "bearer", bearerFormat: "JWT", description: "ID token do Firebase Auth" }, cabecalho: { type: "apiKey", in: "header", name: "x-consultorio", description: 'Versão local, sem login: sempre "1"' } } };
  return doc;
}
