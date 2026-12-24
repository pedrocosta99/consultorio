import { z } from "zod";
import { dinheiroSchema, moedaSchema } from "./money";

const id = z.string().min(1);
/** Instante absoluto em ISO 8601 (UTC). A conversão de fuso acontece só na exibição. */
const instante = z.iso.datetime();
/** Data civil, sem hora: "2026-11-04". */
const dataCivil = z.iso.date();

// ── Consultório ───────────────────────────────────────────────

export const ORIGENS = ["clinica_escola", "particular", "indicacao", "anuncio"] as const;
export const MODALIDADES = ["online", "presencial"] as const;
export const STATUS_PACIENTE = ["ativo", "pausa", "alta", "interrompido"] as const;

export const pacienteSchema = z.object({
  id,
  nome: z.string().min(1),
  /** Iniciais ou pseudônimo — usado quando o modo discreto está ligado. */
  apelido: z.string().min(1),
  contato: z.string().optional(),
  origem: z.enum(ORIGENS),
  modalidade: z.enum(MODALIDADES),
  status: z.enum(STATUS_PACIENTE),
  inicioEm: dataCivil,
  /** Fuso IANA onde o paciente está (ex.: "America/Sao_Paulo"). */
  fuso: z.string(),
  pontosFixos: z.string().default(""),
  /** Arquivado (some das listas, prontuário guardado). Instante ISO ou ausente. */
  arquivadoEm: instante.nullable().optional(),
}).meta({ id: "Paciente" });
export type Paciente = z.infer<typeof pacienteSchema>;

export const COBRANCAS = ["sessao", "mensal"] as const;

export const contratoSchema = z.object({
  id,
  pacienteId: id,
  /** Sessões por semana. */
  frequencia: z.number().int().min(1).max(7),
  /** 1 = segunda … 7 = domingo (ISO). Um item por sessão semanal. */
  diasSemana: z.array(z.number().int().min(1).max(7)).min(1),
  /** "HH:mm" no fuso do consultório. */
  horario: z.string().regex(/^\d{2}:\d{2}$/),
  /** Horário próprio de alguns dias ("1".."7" → "HH:mm"); os outros usam `horario`. */
  horariosDia: z.record(z.string(), z.string().regex(/^\d{2}:\d{2}$/)).optional(),
  duracaoMin: z.number().int().positive(),
  valor: dinheiroSchema,
  cobranca: z.enum(COBRANCAS),
  politicaFaltas: z.string().optional(),
  vigenteDe: dataCivil,
  vigenteAte: dataCivil.nullable(),
}).meta({ id: "Contrato" });
export type Contrato = z.infer<typeof contratoSchema>;

export const ESTADOS_SESSAO = [
  "agendada",
  "realizada",
  "falta_cobrada",
  "falta_nao_cobrada",
  "cancelada",
  "remarcada",
] as const;
export type EstadoSessao = (typeof ESTADOS_SESSAO)[number];

export const sessaoSchema = z.object({
  id,
  pacienteId: id,
  /** Contrato (grade fixa) que gerou a sessão; null/ausente = avulsa. */
  contratoId: id.nullable().optional(),
  inicio: instante,
  duracaoMin: z.number().int().positive(),
  estado: z.enum(ESTADOS_SESSAO),
  valor: dinheiroSchema,
  pago: z.boolean(),
}).meta({ id: "Sessao" });
export type Sessao = z.infer<typeof sessaoSchema>;

/** Sessão gera cobrança? (realizada ou falta cobrada) */
export function sessaoCobravel(estado: EstadoSessao): boolean {
  return estado === "realizada" || estado === "falta_cobrada";
}

export const MEIOS_PAGAMENTO = ["pix", "transferencia", "dinheiro", "cartao"] as const;

export const pagamentoSchema = z.object({
  id,
  pacienteId: id,
  sessaoIds: z.array(id),
  valor: dinheiroSchema,
  data: dataCivil,
  meio: z.enum(MEIOS_PAGAMENTO),
  contaId: id,
  /** Recibo (ex.: Receita Saúde) emitido em: data civil, ou null/ausente = não emitido. */
  reciboEm: dataCivil.nullable().optional(),
  /** Número/código do recibo, se anotado. */
  reciboNumero: z.string().optional(),
}).meta({ id: "Pagamento" });
export type Pagamento = z.infer<typeof pagamentoSchema>;

export const TIPOS_NOTA = ["sessao", "fixa", "supervisao"] as const;

export const notaSchema = z.object({
  id,
  pacienteId: id,
  sessaoId: id.nullable(),
  tipo: z.enum(TIPOS_NOTA),
  texto: z.string(),
  tags: z.array(z.string()),
  levarSupervisao: z.boolean(),
  /** documental = poderia ser exigido; pessoal = anotação do analista. */
  natureza: z.enum(["documental", "pessoal"]),
  /** O que foi discutido na supervisão. */
  supervisaoTexto: z.string().optional(),
  /** Data em que foi discutida na supervisão; null/ausente = ainda a levar. */
  supervisaoEm: dataCivil.nullable().optional(),
  criadoEm: instante,
  atualizadoEm: instante.optional(),
  /** Quem criou / alterou por último (id do usuário); null = o sistema. */
  criadoPor: id.nullable().optional(),
  atualizadoPor: id.nullable().optional(),
}).meta({ id: "Nota" });
export type Nota = z.infer<typeof notaSchema>;

// ── Finanças ──────────────────────────────────────────────────

export const TIPOS_CONTA = ["corrente", "poupanca", "cartao", "dinheiro"] as const;

export const contaSchema = z.object({
  id,
  nome: z.string(),
  instituicao: z.string(),
  pais: z.string().length(2),
  moeda: moedaSchema,
  tipo: z.enum(TIPOS_CONTA),
  ativa: z.boolean(),
}).meta({ id: "Conta" });
export type Conta = z.infer<typeof contaSchema>;

/**
 * Lançamento manual (aluguel da sala, supervisão, um repasse…). Os pagamentos de
 * pacientes NÃO viram lançamento: entram como entrada direto de `pagamentos`.
 */
export const TIPOS_LANCAMENTO = ["entrada", "saida"] as const;

export const lancamentoSchema = z.object({
  id,
  data: dataCivil,
  /** Sempre positivo; o sentido vem de `tipo`. */
  valor: dinheiroSchema,
  tipo: z.enum(TIPOS_LANCAMENTO),
  descricao: z.string(),
  categoria: z.string(),
  /** Fixo mensal: "Lançar fixos do mês" repete o último da série. */
  fixo: z.boolean(),
  /** Liga os meses de um mesmo fixo. null = avulso que nunca foi fixo. */
  serieId: id.nullable(),
}).meta({ id: "Lancamento" });
export type Lancamento = z.infer<typeof lancamentoSchema>;

/** Sugestões no formulário; a categoria aceita texto livre. */
export const CATEGORIAS_SAIDA = ["Aluguel da sala", "Supervisão", "Análise pessoal", "Formação", "Divulgação", "Impostos", "Conselho (CRP)", "Outros"] as const;
export const CATEGORIAS_ENTRADA = ["Repasse", "Aula/Palestra", "Outros"] as const;

// ── Divulgação (anúncios) ─────────────────────────────────────

export const PLATAFORMAS = ["instagram", "google", "facebook", "outro"] as const;

export const campanhaSchema = z.object({
  id,
  nome: z.string().min(1),
  plataforma: z.enum(PLATAFORMAS),
  inicio: dataCivil,
  /** null = campanha em andamento */
  fim: dataCivil.nullable(),
  orcamento: dinheiroSchema,
  gasto: dinheiroSchema,
  impressoes: z.number().int().nonnegative(),
  cliques: z.number().int().nonnegative(),
  /** Mensagens/ligações recebidas por causa do anúncio. */
  contatos: z.number().int().nonnegative(),
  /** Pacientes que começaram a partir desta campanha. */
  pacientesIds: z.array(id),
});
export type Campanha = z.infer<typeof campanhaSchema>;

export const ROTULO_PLATAFORMA: Record<Campanha["plataforma"], string> = {
  instagram: "Instagram",
  google: "Google",
  facebook: "Facebook",
  outro: "Outro",
};

// ── Rótulos em português para a interface ────────────────────

export const ROTULO_ORIGEM: Record<Paciente["origem"], string> = {
  clinica_escola: "Clínica-escola",
  particular: "Particular",
  indicacao: "Indicação",
  anuncio: "Anúncio",
};
export const ROTULO_MODALIDADE: Record<Paciente["modalidade"], string> = {
  online: "Online",
  presencial: "Presencial",
};
export const ROTULO_STATUS: Record<Paciente["status"], string> = {
  ativo: "Ativo",
  pausa: "Em pausa",
  alta: "Alta",
  interrompido: "Interrompido",
};
export const ROTULO_ESTADO: Record<EstadoSessao, string> = {
  agendada: "Agendada",
  realizada: "Realizada",
  falta_cobrada: "Falta cobrada",
  falta_nao_cobrada: "Falta não cobrada",
  cancelada: "Cancelada",
  remarcada: "Remarcada",
};
export const ROTULO_MEIO: Record<Pagamento["meio"], string> = {
  pix: "Pix",
  transferencia: "Transferência",
  dinheiro: "Dinheiro",
  cartao: "Cartão",
};
