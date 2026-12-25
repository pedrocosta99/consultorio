import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { dinheiro } from "@consultorio/shared";
import type { Db } from "./db/conexao";
import { bancoDeTeste, limparBanco } from "./db/teste";
import {
  adicionarFeriado,
  arquivarPaciente,
  atualizarPaciente,
  atualizarSessao,
  carregarConsultorio,
  criarConta,
  criarPaciente,
  ErroDominio,
  excluirPaciente,
  garantirSessoes,
  registrarPagamento,
  removerFeriado,
  salvarContrato,
} from "./servico";
import { saldoPorMoeda } from "@consultorio/shared";

const AGORA = new Date("2026-11-04T17:30:00Z"); // quarta, 14:30 em Brasília
let db: Db;
let pid: string;

const paciente = {
  nome: "Paciente Teste",
  apelido: "P.T.",
  origem: "particular",
  modalidade: "online",
  status: "ativo",
  inicioEm: "2026-11-01",
  fuso: "America/Sao_Paulo",
} as const;

const contrato = {
  diasSemana: [1, 4],
  horario: "08:00",
  duracaoMin: 50,
  valor: dinheiro(25000),
  cobranca: "sessao",
  vigenteDe: "2026-11-01",
} as const;

beforeAll(async () => {
  db = await bancoDeTeste();
});

beforeEach(async () => {
  await limparBanco(db);
  await criarConta(db, { nome: "Conta", instituicao: "Banco", pais: "BR", moeda: "BRL", tipo: "corrente" });
  pid = await criarPaciente(db, { ...paciente });
});

const sessoes = async () => (await carregarConsultorio(db, AGORA)).sessoes;

describe("grade → sessões", () => {
  it("gera 8 semanas a partir de hoje e não duplica ao rodar de novo", async () => {
    await salvarContrato(db, pid, { ...contrato, diasSemana: [...contrato.diasSemana] }, AGORA);
    const n = (await sessoes()).length;
    expect(n).toBe(16); // 2x/semana × 8 semanas (qui 5/11 … seg 28/12)
    expect(await garantirSessoes(db, AGORA)).toBe(0);
    expect(await sessoes()).toHaveLength(n);
  });

  it("remarcada não é recriada na vaga original", async () => {
    await salvarContrato(db, pid, { ...contrato, diasSemana: [4] }, AGORA);
    const s = (await sessoes())[0]!;
    await atualizarSessao(db, s.id, { inicio: "2026-11-06T15:00:00.000Z" }, AGORA);
    await garantirSessoes(db, AGORA);
    expect((await sessoes()).filter((x) => x.inicio.startsWith("2026-11-05"))).toHaveLength(0);
  });

  it("reajuste: o contrato antigo termina na véspera e as futuras usam o valor novo", async () => {
    await salvarContrato(db, pid, { ...contrato, diasSemana: [4] }, AGORA);
    await salvarContrato(db, pid, { ...contrato, diasSemana: [4], valor: dinheiro(30000), vigenteDe: "2026-11-19" }, AGORA);
    const pac = await carregarConsultorio(db, AGORA);
    expect(pac.contratos.map((k) => [k.vigenteDe, k.vigenteAte])).toEqual([
      ["2026-11-01", "2026-11-18"],
      ["2026-11-19", null],
    ]);
    const valores = pac.sessoes.map((s) => `${s.inicio.slice(0, 10)} ${s.valor.centavos}`);
    expect(valores.slice(0, 4)).toEqual(["2026-11-05 25000", "2026-11-12 25000", "2026-11-19 30000", "2026-11-26 30000"]);
  });

  it("feriado remove a sessão gerada daquele dia; tirar o feriado traz de volta", async () => {
    await salvarContrato(db, pid, { ...contrato, diasSemana: [4] }, AGORA);
    await adicionarFeriado(db, { data: "2026-11-12", descricao: "Folga" });
    expect((await sessoes()).some((s) => s.inicio.startsWith("2026-11-12"))).toBe(false);
    await garantirSessoes(db, AGORA);
    expect((await sessoes()).some((s) => s.inicio.startsWith("2026-11-12"))).toBe(false);
    await removerFeriado(db, "2026-11-12", AGORA);
    expect((await sessoes()).some((s) => s.inicio.startsWith("2026-11-12"))).toBe(true);
  });

  it("paciente que sai de ativo perde as sessões futuras agendadas", async () => {
    await salvarContrato(db, pid, { ...contrato, diasSemana: [4] }, AGORA);
    await atualizarPaciente(db, pid, { status: "pausa" }, AGORA);
    expect(await sessoes()).toHaveLength(0);
  });
});

describe("pagamentos e saldo", () => {
  it("marcar como paga cria pagamento; desmarcar apaga; falta não cobrada não fica paga", async () => {
    await salvarContrato(db, pid, { ...contrato, diasSemana: [4] }, AGORA);
    const s = (await sessoes())[0]!;
    await atualizarSessao(db, s.id, { estado: "realizada", pago: true }, AGORA);
    expect((await carregarConsultorio(db, AGORA)).pagamentos).toHaveLength(1);
    await atualizarSessao(db, s.id, { estado: "falta_nao_cobrada" }, AGORA);
    const pac = await carregarConsultorio(db, AGORA);
    expect(pac.pagamentos).toHaveLength(0);
    expect(pac.sessoes[0]!.pago).toBe(false);
    await expect(atualizarSessao(db, s.id, { pago: true }, AGORA)).rejects.toThrow(ErroDominio);
  });

  it("pagamento mensal quita várias sessões e o saldo fecha", async () => {
    await salvarContrato(db, pid, { ...contrato, diasSemana: [4] }, AGORA);
    const [a, b] = await sessoes();
    await atualizarSessao(db, a!.id, { estado: "realizada" }, AGORA);
    await atualizarSessao(db, b!.id, { estado: "falta_cobrada" }, AGORA);
    const depois = new Date("2026-11-20T00:00:00Z");
    const contaId = (await carregarConsultorio(db, AGORA)).contas[0]!.id;
    await registrarPagamento(db, { pacienteId: pid, valor: dinheiro(50000), data: "2026-11-20", meio: "pix", contaId, sessaoIds: [a!.id, b!.id] });
    const pac = await carregarConsultorio(db, depois);
    expect(pac.sessoes.filter((s) => s.pago)).toHaveLength(2);
    expect(saldoPorMoeda(pac.sessoes, pac.pagamentos, depois)).toEqual([]);
  });

  it("recusa conta de outra moeda", async () => {
    const contaId = (await carregarConsultorio(db, AGORA)).contas[0]!.id;
    await expect(registrarPagamento(db, { pacienteId: pid, valor: dinheiro(6000, "EUR"), data: "2026-11-04", meio: "transferencia", contaId, sessaoIds: [] })).rejects.toThrow(/em BRL/);
  });
});

describe("arquivar e excluir", () => {
  it("só permite para interrompido", async () => {
    await expect(arquivarPaciente(db, pid, AGORA)).rejects.toThrow(/interrompido/);
    await expect(excluirPaciente(db, pid)).rejects.toThrow(/interrompido/);
  });

  it("arquivar guarda o prontuário; excluir apaga tudo", async () => {
    await salvarContrato(db, pid, { ...contrato, diasSemana: [4] }, AGORA);
    await atualizarPaciente(db, pid, { status: "interrompido" }, AGORA);
    await arquivarPaciente(db, pid, AGORA);
    expect((await carregarConsultorio(db, AGORA)).pacientes[0]!.arquivadoEm).toBe(AGORA.toISOString());
    await excluirPaciente(db, pid);
    const pac = await carregarConsultorio(db, AGORA);
    expect(pac.pacientes).toHaveLength(0);
    expect(pac.contratos).toHaveLength(0);
  });
});

describe("moedas", () => {
  it("começa só com BRL; liga e desliga extras; não desliga com contrato vigente", async () => {
    const { definirMoedas, moedasAtivas } = await import("./servico");
    expect(await moedasAtivas(db)).toEqual(["BRL"]);
    await definirMoedas(db, ["EUR"]);
    expect(await moedasAtivas(db)).toEqual(["BRL", "EUR"]);
    await salvarContrato(db, pid, { ...contrato, diasSemana: [4], valor: dinheiro(6000, "EUR") }, AGORA);
    await expect(definirMoedas(db, [])).rejects.toThrow(/EUR/);
  });
});

describe("notas e busca (tsvector)", () => {
  it("cria, edita, apaga e busca sem acento e por prefixo", async () => {
    const { criarNota, atualizarNota, excluirNota, buscar } = await import("./servico");
    const id = await criarNota(db, { pacienteId: pid, texto: "Sonhou com o **Lírio** na praça de Itu." });
    expect((await buscar(db, "lirio"))).toHaveLength(1); // sem acento acha com acento
    expect((await buscar(db, "son"))).toHaveLength(1); // prefixo
    expect((await buscar(db, "praca itu"))[0]!.trecho).toContain("[[praça]]");
    expect((await buscar(db, "inexistente"))).toHaveLength(0);
    await atualizarNota(db, id, { texto: "Outra coisa" });
    expect((await buscar(db, "lirio"))).toHaveLength(0);
    expect((await buscar(db, "outra"))).toHaveLength(1);
    await excluirNota(db, id);
    expect((await buscar(db, "outra"))).toHaveLength(0);
  });

  it("pontos fixos entram na busca; caracteres especiais não quebram a consulta", async () => {
    const { buscar } = await import("./servico");
    await atualizarPaciente(db, pid, { pontosFixos: "Relação com a mãe; sonho recorrente." }, AGORA);
    expect((await buscar(db, "MAE"))[0]).toMatchObject({ origem: "fixos", pacienteId: pid });
    expect((await buscar(db, '"mãe" * ( ^:'))).toHaveLength(1);
    expect((await buscar(db, "mãe OR pai"))).toHaveLength(0); // OR é palavra comum, não operador
  });

  it("excluir o paciente apaga as notas e o índice", async () => {
    const { criarNota, buscar } = await import("./servico");
    await criarNota(db, { pacienteId: pid, texto: "nota que some" });
    await atualizarPaciente(db, pid, { status: "interrompido" }, AGORA);
    await excluirPaciente(db, pid);
    expect((await buscar(db, "some"))).toHaveLength(0);
    expect((await carregarConsultorio(db, AGORA)).notas).toHaveLength(0);
  });
});

describe("lançamentos e fixos mensais", () => {
  const aluguel = { tipo: "saida", descricao: "Aluguel da sala", valor: dinheiro(90000), data: "2026-09-30", categoria: "Aluguel da sala", fixo: true } as const;

  it("cria, edita e exclui; o valor é sempre positivo", async () => {
    const { criarLancamento, atualizarLancamento, excluirLancamento } = await import("./servico");
    const id = await criarLancamento(db, { ...aluguel, fixo: false });
    await atualizarLancamento(db, id, { valor: dinheiro(95000), descricao: "Sala" });
    const [l] = (await carregarConsultorio(db, AGORA)).lancamentos;
    expect(l).toMatchObject({ id, valor: dinheiro(95000), descricao: "Sala", fixo: false, serieId: null });
    await excluirLancamento(db, id);
    expect((await carregarConsultorio(db, AGORA)).lancamentos).toEqual([]);
    await expect(excluirLancamento(db, id)).rejects.toThrow(ErroDominio);
  });

  it("recusa moeda desligada", async () => {
    const { criarLancamento } = await import("./servico");
    await expect(criarLancamento(db, { ...aluguel, valor: dinheiro(100, "EUR") })).rejects.toThrow(/EUR/);
  });

  it("lançar fixos repete o último da série, ajusta o dia e não duplica", async () => {
    const { criarLancamento, lancarFixos, atualizarLancamento } = await import("./servico");
    const id = await criarLancamento(db, aluguel);
    await criarLancamento(db, { ...aluguel, descricao: "Livros", fixo: false });
    expect(await lancarFixos(db, "2026-10")).toBe(1);
    expect(await lancarFixos(db, "2026-10")).toBe(0);
    expect(await lancarFixos(db, "2026-11")).toBe(1);
    const serie = (await carregarConsultorio(db, AGORA)).lancamentos.filter((l) => l.serieId === id).map((l) => l.data);
    expect(serie).toEqual(["2026-11-30", "2026-10-30", "2026-09-30"]);
    // Desmarcar o fixo no último encerra a série.
    const ultimo = (await carregarConsultorio(db, AGORA)).lancamentos.find((l) => l.data === "2026-11-30")!;
    await atualizarLancamento(db, ultimo.id, { fixo: false });
    expect(await lancarFixos(db, "2026-12")).toBe(0);
  });
});

describe("recibos e mensagens", () => {
  it("marca e desmarca o recibo de um pagamento", async () => {
    const { marcarRecibo } = await import("./servico");
    const conta = (await carregarConsultorio(db, AGORA)).contas[0]!;
    const id = await registrarPagamento(db, { pacienteId: pid, valor: dinheiro(25000), data: "2026-11-03", meio: "pix", contaId: conta.id, sessaoIds: [] });
    const pg = async () => (await carregarConsultorio(db, AGORA)).pagamentos.find((p) => p.id === id)!;
    expect((await pg()).reciboEm).toBeNull();
    await marcarRecibo(db, id, { em: "2026-11-04", numero: "RS-123" });
    expect(await pg()).toMatchObject({ reciboEm: "2026-11-04", reciboNumero: "RS-123" });
    await marcarRecibo(db, id, { em: null, numero: "ignorado" });
    expect((await pg()).reciboEm).toBeNull();
    expect((await pg()).reciboNumero).toBeUndefined();
    await expect(marcarRecibo(db, "nao-existe", { em: null })).rejects.toThrow(ErroDominio);
  });

  it("mensagens começam no padrão e guardam o que foi salvo", async () => {
    const { definirMensagens } = await import("./servico");
    const { MENSAGENS_PADRAO } = await import("@consultorio/shared");
    expect((await carregarConsultorio(db, AGORA)).mensagens).toEqual(MENSAGENS_PADRAO);
    await definirMensagens(db, { ...MENSAGENS_PADRAO, chavePix: "fulana@exemplo.com" });
    expect((await carregarConsultorio(db, AGORA)).mensagens.chavePix).toBe("fulana@exemplo.com");
  });
});

describe("supervisão: o que foi discutido", () => {
  it("guarda texto e data, e a busca acha o texto discutido", async () => {
    const { criarNota, atualizarNota, buscar } = await import("./servico");
    const p = await criarPaciente(db, { ...paciente });
    const id = await criarNota(db, { pacienteId: p, texto: "Sonho com escadas", levarSupervisao: true });
    let n = (await carregarConsultorio(db, AGORA)).notas.find((x) => x.id === id)!;
    expect(n.supervisaoEm).toBeNull();
    expect(n.supervisaoTexto).toBeUndefined();
    await atualizarNota(db, id, { supervisaoTexto: "Supervisora sugeriu pensar na transferência", supervisaoEm: "2026-11-04" });
    n = (await carregarConsultorio(db, AGORA)).notas.find((x) => x.id === id)!;
    expect(n).toMatchObject({ supervisaoEm: "2026-11-04", supervisaoTexto: "Supervisora sugeriu pensar na transferência", levarSupervisao: true });
    expect((await buscar(db, "transferencia")).map((r) => r.refId)).toEqual([id]);
    expect((await buscar(db, "escadas")).map((r) => r.refId)).toEqual([id]);
  });
});

describe("agenda: esta e as seguintes", () => {
  const brt = (dia: string, hora: string) => new Date(`${dia}T${hora}:00-03:00`).toISOString();
  const doDia = async (dia: string) => (await sessoes()).filter((s) => s.inicio.startsWith(dia));

  it("move a vaga e as seguintes; antes dela nada muda e os outros dias ficam no horário", async () => {
    const { alterarDaquiEmDiante } = await import("./servico");
    await salvarContrato(db, pid, { ...contrato, diasSemana: [...contrato.diasSemana] }, AGORA);
    const qui12 = (await doDia("2026-11-12"))[0]!;
    expect(await alterarDaquiEmDiante(db, qui12.id, { inicio: brt("2026-11-13", "10:00"), duracaoMin: 50 }, AGORA)).toEqual({ mantidas: 0 });

    expect((await doDia("2026-11-05"))[0]!.inicio).toBe(brt("2026-11-05", "08:00")); // antes: intacta
    expect(await doDia("2026-11-12")).toHaveLength(0);
    expect((await doDia("2026-11-13"))[0]!.inicio).toBe(brt("2026-11-13", "10:00"));
    expect((await doDia("2026-11-16"))[0]!.inicio).toBe(brt("2026-11-16", "08:00")); // segunda continua às 8
    expect((await doDia("2026-11-20"))[0]!.inicio).toBe(brt("2026-11-20", "10:00"));

    const ks = (await carregarConsultorio(db, AGORA)).contratos.sort((a, b) => a.vigenteDe.localeCompare(b.vigenteDe));
    expect(ks.map((k) => [k.vigenteDe, k.vigenteAte, k.diasSemana])).toEqual([
      ["2026-11-01", "2026-11-11", [1, 4]],
      ["2026-11-12", null, [1, 5]],
    ]);
    expect(ks[1]!.horariosDia).toEqual({ "5": "10:00" });
  });

  it("sessão com nota fica como está e não é duplicada", async () => {
    const { alterarDaquiEmDiante, criarNota } = await import("./servico");
    await salvarContrato(db, pid, { ...contrato, diasSemana: [...contrato.diasSemana] }, AGORA);
    await criarNota(db, { pacienteId: pid, sessaoId: (await doDia("2026-11-16"))[0]!.id, texto: "preparo" });
    const r = await alterarDaquiEmDiante(db, (await doDia("2026-11-12"))[0]!.id, { inicio: brt("2026-11-12", "09:00"), duracaoMin: 45 }, AGORA);
    expect(r.mantidas).toBe(1);
    expect(await doDia("2026-11-16")).toHaveLength(1);
    expect((await doDia("2026-11-16"))[0]!.inicio).toBe(brt("2026-11-16", "08:00"));
    expect((await doDia("2026-11-19"))[0]).toMatchObject({ inicio: brt("2026-11-19", "09:00"), duracaoMin: 45 });
  });

  it("na primeira vaga do contrato, muda o contrato no lugar", async () => {
    const { alterarDaquiEmDiante } = await import("./servico");
    await salvarContrato(db, pid, { ...contrato, diasSemana: [4], vigenteDe: "2026-11-05" }, AGORA);
    await alterarDaquiEmDiante(db, (await doDia("2026-11-05"))[0]!.id, { inicio: brt("2026-11-05", "18:00"), duracaoMin: 50 }, AGORA);
    const ks = (await carregarConsultorio(db, AGORA)).contratos;
    expect(ks).toHaveLength(1);
    expect(ks[0]).toMatchObject({ horario: "18:00", vigenteDe: "2026-11-05" });
    expect((await sessoes()).every((s) => s.inicio.endsWith("T21:00:00.000Z"))).toBe(true);
  });

  it("sessão avulsa não tem seguintes; duração muda só na sessão", async () => {
    const { alterarDaquiEmDiante, criarSessaoAvulsa } = await import("./servico");
    const id = await criarSessaoAvulsa(db, { pacienteId: pid, inicio: brt("2026-11-10", "15:00"), duracaoMin: 50, valor: dinheiro(20000) });
    await expect(alterarDaquiEmDiante(db, id, { inicio: brt("2026-11-10", "16:00"), duracaoMin: 50 }, AGORA)).rejects.toThrow(ErroDominio);
    await atualizarSessao(db, id, { duracaoMin: 80 }, AGORA);
    expect((await sessoes()).find((s) => s.id === id)).toMatchObject({ duracaoMin: 80, contratoId: null });
  });

  it("várias avulsas em horários livres; repetidas contam uma vez e a grade nova não as apaga", async () => {
    const { criarSessoesAvulsas } = await import("./servico");
    const inicios = [brt("2026-11-13", "17:30"), brt("2026-11-10", "15:00"), brt("2026-11-10", "15:00"), brt("2026-11-10", "19:00")];
    const ids = await criarSessoesAvulsas(db, { pacienteId: pid, inicios, duracaoMin: 50, valor: dinheiro(20000) });
    expect(ids).toHaveLength(3);
    await salvarContrato(db, pid, { ...contrato, diasSemana: [1, 4] }, AGORA);
    await salvarContrato(db, pid, { ...contrato, diasSemana: [2], vigenteDe: "2026-11-09" }, AGORA);
    const minhas = (await sessoes()).filter((s) => ids.includes(s.id));
    expect(minhas.map((s) => s.inicio).sort()).toEqual([brt("2026-11-10", "15:00"), brt("2026-11-10", "19:00"), brt("2026-11-13", "17:30")]);
    await expect(criarSessoesAvulsas(db, { pacienteId: "p_nao", inicios, duracaoMin: 50, valor: dinheiro(20000) })).rejects.toThrow(ErroDominio);
  });

  it("excluir avulsas: tudo ou nada, e nunca as da grade nem as pagas", async () => {
    const { criarSessoesAvulsas, excluirSessoesAvulsas } = await import("./servico");
    await salvarContrato(db, pid, { ...contrato, diasSemana: [1, 4] }, AGORA);
    const antes = (await sessoes()).length;
    const [a, b, c] = await criarSessoesAvulsas(db, { pacienteId: pid, inicios: ["10", "11", "12"].map((d) => brt(`2026-11-${d}`, "15:00")), duracaoMin: 50, valor: dinheiro(20000) });
    await criarConta(db, { nome: "Conta", instituicao: "Banco", pais: "BR", moeda: "BRL", tipo: "corrente" });
    await atualizarSessao(db, c!, { estado: "realizada", pago: true }, AGORA);
    const daGrade = (await sessoes()).find((s) => s.contratoId)!.id;
    await expect(excluirSessoesAvulsas(db, [a!, c!])).rejects.toThrow(ErroDominio);
    await expect(excluirSessoesAvulsas(db, [a!, daGrade])).rejects.toThrow(ErroDominio);
    expect(await sessoes()).toHaveLength(antes + 3);
    await excluirSessoesAvulsas(db, [a!, b!]);
    expect(await sessoes()).toHaveLength(antes + 1);
  });
});

describe("compromissos", () => {
  const sup = {
    tipo: "compromisso",
    titulo: "Supervisão",
    categoria: "Supervisão",
    inicio: "2026-11-02T12:00:00.000Z", // segunda 09:00
    duracaoMin: 60,
    recorrencia: "FREQ=WEEKLY;BYDAY=MO,WE",
  } as const;
  const lista = async () => (await carregarConsultorio(db, AGORA)).compromissos;
  const datas = async (de: string, ate: string) => {
    const { ocorrencias } = await import("@consultorio/shared");
    return (await lista()).flatMap((c) => ocorrencias(c, de, ate).map((o) => `${o.data}@${o.inicio.slice(11, 16)}`)).sort();
  };

  it("vincular a um paciente: a ocorrência vira sessão e as outras continuam", async () => {
    const { criarCompromisso, alterarCompromisso, vincularCompromisso } = await import("./servico");
    const valor = dinheiro(18000);
    const id = await criarCompromisso(db, sup);
    await alterarCompromisso(db, id, { alcance: "este", data: "2026-11-04", inicio: "2026-11-04T14:00:00.000Z" });
    const s = await vincularCompromisso(db, id, { data: "2026-11-04", pacienteId: pid, valor });
    expect((await carregarConsultorio(db, AGORA)).sessoes.find((x) => x.id === s)).toMatchObject({ pacienteId: pid, inicio: "2026-11-04T14:00:00.000Z", duracaoMin: 60, estado: "agendada", valor });
    expect(await datas("2026-11-02", "2026-11-09")).toEqual(["2026-11-02@12:00", "2026-11-09@12:00"]);
    // De novo, ou num dia em que não acontece: recusa, sem duplicar.
    await expect(vincularCompromisso(db, id, { data: "2026-11-04", pacienteId: pid, valor })).rejects.toThrow(ErroDominio);
    await expect(vincularCompromisso(db, id, { data: "2026-11-05", pacienteId: pid, valor })).rejects.toThrow(ErroDominio);
    // Sem repetição: o compromisso some. Paciente errado: nada muda.
    const unico = await criarCompromisso(db, { ...sup, recorrencia: null });
    await expect(vincularCompromisso(db, unico, { data: "2026-11-02", pacienteId: "p_nao", valor })).rejects.toThrow(ErroDominio);
    expect(await lista()).toHaveLength(2);
    await vincularCompromisso(db, unico, { data: "2026-11-02", pacienteId: pid, valor });
    expect(await lista()).toHaveLength(1);
  });

  it("este: vira exceção só daquela ocorrência", async () => {
    const { criarCompromisso, alterarCompromisso } = await import("./servico");
    const id = await criarCompromisso(db, sup);
    expect(await alterarCompromisso(db, id, { alcance: "este", data: "2026-11-04", inicio: "2026-11-04T14:00:00.000Z" })).toBe(id);
    expect(await datas("2026-11-02", "2026-11-09")).toEqual(["2026-11-02@12:00", "2026-11-04@14:00", "2026-11-09@12:00"]);
  });

  it("seguintes: a série antiga para na véspera e a nova muda o dia", async () => {
    const { criarCompromisso, alterarCompromisso } = await import("./servico");
    const id = await criarCompromisso(db, sup);
    const novo = await alterarCompromisso(db, id, { alcance: "seguintes", data: "2026-11-11", inicio: "2026-11-12T13:00:00.000Z" });
    expect(novo).not.toBe(id);
    const cs = await lista();
    expect(cs.find((c) => c.id === id)!.recorrencia).toBe("FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20261110");
    expect(cs.find((c) => c.id === novo)!.recorrencia).toBe("FREQ=WEEKLY;BYDAY=MO,TH");
    expect(await datas("2026-11-09", "2026-11-19")).toEqual(["2026-11-09@12:00", "2026-11-12@13:00", "2026-11-16@13:00", "2026-11-19@13:00"]);
  });

  it("todos: desloca a série inteira e mantém cancelamentos", async () => {
    const { criarCompromisso, alterarCompromisso, excluirCompromisso } = await import("./servico");
    const id = await criarCompromisso(db, sup);
    await excluirCompromisso(db, id, { alcance: "este", data: "2026-11-09" });
    await alterarCompromisso(db, id, { alcance: "todos", data: "2026-11-04", inicio: "2026-11-04T13:00:00.000Z", duracaoMin: 50, titulo: "Supervisão (Ana)" });
    const c = (await lista())[0]!;
    expect(c).toMatchObject({ inicio: "2026-11-02T13:00:00.000Z", duracaoMin: 50, titulo: "Supervisão (Ana)" });
    expect(await datas("2026-11-02", "2026-11-11")).toEqual(["2026-11-02@13:00", "2026-11-04@13:00", "2026-11-11@13:00"]);
  });

  it("excluir: este, seguintes e todos", async () => {
    const { criarCompromisso, excluirCompromisso } = await import("./servico");
    const id = await criarCompromisso(db, sup);
    await excluirCompromisso(db, id, { alcance: "seguintes", data: "2026-11-09" });
    expect(await datas("2026-11-01", "2026-11-30")).toEqual(["2026-11-02@12:00", "2026-11-04@12:00"]);
    await excluirCompromisso(db, id, { alcance: "todos", data: "2026-11-02" });
    expect(await lista()).toEqual([]);
    const unico = await criarCompromisso(db, { ...sup, tipo: "bloqueio", titulo: "Dentista", recorrencia: null });
    await excluirCompromisso(db, unico, { alcance: "este", data: "2026-11-02" });
    expect(await lista()).toEqual([]);
  });
});

describe("cotações", () => {
  it("manual substitui a do Banco Central; o Banco Central não passa por cima da manual", async () => {
    const { definirCotacao, gravarCotacoesBcb, excluirCotacao } = await import("./servico");
    expect(await gravarCotacoesBcb(db, [{ data: "2026-11-03", moeda: "USD", taxa: 54000, fonte: "bcb" }])).toBe(1);
    await definirCotacao(db, { data: "2026-11-03", moeda: "USD", taxa: 55000 });
    expect(await gravarCotacoesBcb(db, [{ data: "2026-11-03", moeda: "USD", taxa: 53000, fonte: "bcb" }])).toBe(0);
    expect((await carregarConsultorio(db, AGORA)).cotacoes).toEqual([{ data: "2026-11-03", moeda: "USD", taxa: 55000, fonte: "manual" }]);
    await excluirCotacao(db, "USD", "2026-11-03");
    expect((await carregarConsultorio(db, AGORA)).cotacoes).toEqual([]);
  });

  it("buscarPtax monta a consulta do Banco Central e lê o fechamento", async () => {
    const { buscarPtax } = await import("./servico");
    let url = "";
    const falso = (async (u: string) => {
      url = u;
      return new Response(JSON.stringify({ value: [{ cotacaoVenda: 6.2, dataHoraCotacao: "2026-11-03 13:00:00", tipoBoletim: "Fechamento PTAX" }] }));
    }) as unknown as typeof fetch;
    expect(await buscarPtax("EUR", "2026-11-01", "2026-11-04", falso)).toEqual([{ data: "2026-11-03", moeda: "EUR", taxa: 62000, fonte: "bcb" }]);
    expect(url).toContain("@moeda='EUR'&@dataInicial='11-01-2026'&@dataFinalCotacao='11-04-2026'");
  });
});

describe("autoria, conflito de nota e registro de acesso", () => {
  it("nota guarda quem criou/alterou e recusa versão velha (409)", async () => {
    const { criarNota, atualizarNota, versaoDaNota } = await import("./servico");
    const id = await criarNota(db, { pacienteId: pid, texto: "primeira" }, "u_a");
    const v1 = await versaoDaNota(db, id);
    await new Promise((r) => setTimeout(r, 2));
    const v2 = await atualizarNota(db, id, { texto: "segunda", versao: v1 }, "u_b");
    expect(v2).not.toBe(v1);
    await expect(atualizarNota(db, id, { texto: "aba antiga", versao: v1 })).rejects.toThrow(/outro lugar/);
    await atualizarNota(db, id, { texto: "forçado" }); // sem versão: sobrescreve
    const n = (await carregarConsultorio(db, AGORA)).notas.find((x) => x.id === id) as unknown as { texto: string; criadoPor: string; atualizadoPor: string };
    expect(n).toMatchObject({ texto: "forçado", criadoPor: "u_a", atualizadoPor: "u_local" });
  });

  it("registro de acesso lista o mais recente primeiro, sem conteúdo", async () => {
    const { registrarAcesso, listarAcessos, contextoLocal } = await import("./servico");
    const ctx = await contextoLocal(db);
    await registrarAcesso(db, ctx, "abriu_ficha", pid, new Date("2026-11-04T10:00:00Z"));
    await registrarAcesso(db, ctx, "buscou", null, new Date("2026-11-04T11:00:00Z"));
    expect(await listarAcessos(db, ctx.consultorioId)).toEqual([
      { em: "2026-11-04T11:00:00.000Z", acao: "buscou", pacienteId: null, usuario: "Você" },
      { em: "2026-11-04T10:00:00.000Z", acao: "abriu_ficha", pacienteId: pid, usuario: "Você" },
    ]);
  });
});
