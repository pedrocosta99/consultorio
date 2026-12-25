import { useEffect, useRef, useState, type FormEvent } from "react";
import { ChevronDown } from "lucide-react";
import { useNavigate } from "react-router";
import {
  contratoEntradaSchema,
  FUSO_CONSULTORIO,
  lerCentavos,
  MODALIDADES,
  ORIGENS,
  pacienteEntradaSchema,
  ROTULO_MODALIDADE,
  ROTULO_ORIGEM,
  ROTULO_STATUS,
  STATUS_PACIENTE,
  type ContratoEntrada,
  type Moeda,
  type Paciente,
} from "@consultorio/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useAvisos } from "@/app/avisos";
import { useDados } from "@/app/dados";
import { cn } from "@/lib/utils";
import { chaveDia, fmt, FUSOS_DISPONIVEIS, nomeFuso, offsetFuso } from "@/lib/datas";
import { Campo, CampoDinheiro, SeletorDias, SeletorSimples } from "./campos";

/** "Maria Clara Souza" → "M.C.S." */
export function iniciais(nome: string): string {
  const partes = nome
    .trim()
    .split(/\s+/)
    .filter((p) => p.length > 2 || /^[A-ZÀ-Ú]/.test(p))
    .filter((p) => !/^(da|de|do|das|dos|e)$/i.test(p));
  // Nomes curtos ("jô") não passam no filtro: usa a primeira letra.
  if (partes.length === 0) return nome.trim() ? `${nome.trim().charAt(0).toUpperCase()}.` : "";
  return partes
    .slice(0, 3)
    .map((p) => p.charAt(0).toUpperCase() + ".")
    .join("");
}

export interface GradeForm {
  diasSemana: number[];
  horario: string;
  /** Horário de cada dia ("1".."7"); null = o mesmo em todos. */
  horariosDia: Record<string, string> | null;
  duracaoMin: string;
  valor: { texto: string; moeda: Moeda };
  cobranca: "sessao" | "mensal";
}

export const GRADE_PADRAO: GradeForm = { diasSemana: [], horario: "", horariosDia: null, duracaoMin: "50", valor: { texto: "", moeda: "BRL" }, cobranca: "sessao" };

/** Valida a grade do formulário e devolve a entrada da API (ou o primeiro erro). */
export function validarGrade(g: GradeForm, vigenteDe: string): { ok: true; dados: ContratoEntrada } | { ok: false; erro: string; campo?: string } {
  const centavos = lerCentavos(g.valor.texto);
  const doDia = (d: number) => g.horariosDia?.[String(d)] ?? g.horario;
  const semHorario = g.horariosDia ? g.diasSemana.find((d) => !doDia(d)) : undefined;
  if (semHorario) return { ok: false, erro: "Informe o horário.", campo: `horario${semHorario}` };
  const horario = g.horariosDia && g.diasSemana[0] ? doDia(g.diasSemana[0]) : g.horario;
  const proprios = g.horariosDia ? g.diasSemana.filter((d) => doDia(d) !== horario).map((d) => [String(d), doDia(d)] as const) : [];
  const r = contratoEntradaSchema.safeParse({
    diasSemana: g.diasSemana,
    horario,
    ...(proprios.length ? { horariosDia: Object.fromEntries(proprios) } : {}),
    duracaoMin: Number(g.duracaoMin),
    valor: { centavos: centavos ?? 0, moeda: g.valor.moeda },
    cobranca: g.cobranca,
    vigenteDe,
  });
  if (r.success) return { ok: true, dados: r.data };
  const { path, message } = r.error.issues[0]!;
  const campo = String(path[0]);
  if (campo === "valor" && centavos === null) return { ok: false, erro: "Informe o valor da sessão.", campo };
  if (campo === "horario" && !horario) return { ok: false, erro: "Informe o horário.", campo };
  return { ok: false, erro: message, campo };
}

export interface ErroCampo {
  campo?: string;
  texto: string;
}

const NOME_DIA = ["", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado", "Domingo"];

export function CamposGrade({ grade, aoMudar, erro }: { grade: GradeForm; aoMudar: (g: GradeForm) => void; erro?: ErroCampo | null }) {
  const erroDe = (campo: string) => (erro?.campo === campo ? erro.texto : null);
  const porDia = grade.horariosDia;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Campo rotulo="Dias da semana" campo="diasSemana" erro={erroDe("diasSemana")} className="sm:col-span-2">
        {(id) => <SeletorDias id={id} valor={grade.diasSemana} aoMudar={(diasSemana) => aoMudar({ ...grade, diasSemana })} />}
      </Campo>
      {(grade.diasSemana.length > 1 || porDia) && (
        <div className="flex flex-col gap-3 sm:col-span-2">
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="horario-por-dia" className="text-sm font-normal">
              Horário diferente em cada dia
            </Label>
            <Switch id="horario-por-dia" checked={!!porDia} onCheckedChange={(v) => aoMudar({ ...grade, horariosDia: v ? {} : null })} />
          </div>
          {porDia && (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              {grade.diasSemana.map((d) => (
                <Campo key={d} rotulo={NOME_DIA[d]!} campo={`horario${d}`} erro={erroDe(`horario${d}`)}>
                  {(id) => (
                    <Input
                      id={id}
                      type="time"
                      step={300}
                      value={porDia[String(d)] ?? grade.horario}
                      onChange={(e) => aoMudar({ ...grade, horariosDia: { ...porDia, [String(d)]: e.target.value } })}
                    />
                  )}
                </Campo>
              ))}
            </div>
          )}
        </div>
      )}
      <div className={cn("grid gap-3", !porDia && "grid-cols-2")}>
        {!porDia && <Campo rotulo="Horário" campo="horario" erro={erroDe("horario")}>{(id) => <Input id={id} type="time" step={300} value={grade.horario} onChange={(e) => aoMudar({ ...grade, horario: e.target.value })} />}</Campo>}
        <Campo rotulo="Duração (min)" campo="duracaoMin" erro={erroDe("duracaoMin")}>
          {(id) => <Input id={id} type="number" min={5} max={240} value={grade.duracaoMin} onChange={(e) => aoMudar({ ...grade, duracaoMin: e.target.value })} />}
        </Campo>
      </div>
      <Campo rotulo="Valor por sessão" campo="valor" erro={erroDe("valor")}>{(id, d) => <CampoDinheiro id={id} descricaoId={d} valor={grade.valor} aoMudar={(valor) => aoMudar({ ...grade, valor })} />}</Campo>
      <Campo rotulo="Cobrança" className="sm:col-span-2">
        {(id) => (
          <SeletorSimples
            id={id}
            valor={grade.cobranca}
            aoMudar={(cobranca) => aoMudar({ ...grade, cobranca })}
            opcoes={[
              ["sessao", "Por sessão"],
              ["mensal", "Fechamento mensal"],
            ]}
          />
        )}
      </Campo>
    </div>
  );
}

export function opcoesFuso(atual?: string): Array<readonly [string, string]> {
  const lista = FUSOS_DISPONIVEIS.includes(atual ?? "") || !atual ? FUSOS_DISPONIVEIS : [...FUSOS_DISPONIVEIS, atual];
  return lista.map((f) => [f, `${nomeFuso(f)} (${offsetFuso(f)})`] as const);
}

export function DialogoPaciente({ aberto, aoFechar, paciente }: { aberto: boolean; aoFechar: () => void; paciente?: Paciente }) {
  const { mutar } = useDados();
  const { avisar } = useAvisos();
  const navegar = useNavigate();
  const editando = !!paciente;
  const hoje = chaveDia(new Date(), FUSO_CONSULTORIO);

  const inicial = () => ({
    nome: paciente?.nome ?? "",
    apelido: paciente?.apelido ?? "",
    contato: paciente?.contato ?? "",
    origem: paciente?.origem ?? ("particular" as Paciente["origem"]),
    modalidade: paciente?.modalidade ?? ("presencial" as Paciente["modalidade"]),
    status: paciente?.status ?? ("ativo" as Paciente["status"]),
    inicioEm: paciente?.inicioEm ?? hoje,
    fuso: paciente?.fuso ?? FUSO_CONSULTORIO,
  });
  const [f, setF] = useState(inicial);
  const [apelidoManual, setApelidoManual] = useState(editando);
  const [comGrade, setComGrade] = useState(true);
  const [grade, setGrade] = useState<GradeForm>(GRADE_PADRAO);
  const [erro, setErro] = useState<ErroCampo | null>(null);
  const [detalhes, setDetalhes] = useState(editando);
  // Cadastro já salvo cujo horário fixo falhou: a nova tentativa não cria outro paciente.
  const [idSalvo, setIdSalvo] = useState<string | null>(null);
  const formulario = useRef<HTMLFormElement>(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    if (aberto) {
      setF(inicial());
      setApelidoManual(editando);
      setGrade(GRADE_PADRAO);
      setComGrade(true);
      setErro(null);
      setDetalhes(editando);
      setIdSalvo(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aberto]);

  // Leva a tela até o campo com erro; se ele estiver em "Mais detalhes", já foi aberto.
  useEffect(() => {
    if (!erro?.campo) return;
    const alvo = formulario.current?.querySelector(`[data-campo="${erro.campo}"]`);
    (alvo?.querySelector<HTMLElement>("input") ?? alvo?.querySelector<HTMLElement>("button"))?.focus();
  }, [erro]);

  const erroDe = (campo: string) => (erro?.campo === campo ? erro.texto : null);

  const mudar = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) =>
    setF((atual) => ({ ...atual, [k]: v, ...(k === "nome" && !apelidoManual ? { apelido: iniciais(String(v)) } : {}) }));

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setErro(null);
    const r = pacienteEntradaSchema.safeParse(f);
    if (!r.success) {
      const { path, message } = r.error.issues[0]!;
      const campo = String(path[0]);
      if (campo !== "nome") setDetalhes(true);
      return setErro({ campo, texto: message });
    }
    const g = !editando && comGrade ? validarGrade(grade, r.data.inicioEm > hoje ? r.data.inicioEm : hoje) : null;
    if (g && !g.ok) return setErro({ campo: g.campo, texto: g.erro });
    setEnviando(true);
    let salvo = idSalvo;
    try {
      if (editando) {
        await mutar("PATCH", `/pacientes/${paciente.id}`, r.data);
        avisar("Cadastro atualizado.");
      } else {
        if (salvo) await mutar("PATCH", `/pacientes/${salvo}`, r.data);
        else salvo = (await mutar<{ id: string }>("POST", "/pacientes", r.data)).id;
        setIdSalvo(salvo);
        if (g?.ok) await mutar("POST", `/pacientes/${salvo}/contratos`, g.dados);
        avisar(g?.ok ? "Paciente cadastrado e sessões criadas na agenda." : "Paciente cadastrado.");
        navegar(`/pacientes/${salvo}`);
      }
      aoFechar();
    } catch (err) {
      const motivo = err instanceof Error ? err.message : "Não foi possível salvar.";
      setErro({ texto: !editando && salvo ? `O paciente foi salvo, mas o horário fixo não. ${motivo}` : motivo });
    } finally {
      setEnviando(false);
    }
  };

  return (
    <Dialog open={aberto} onOpenChange={(v) => !v && aoFechar()}>
      <DialogContent className="max-h-[92dvh] scroll-pb-24 overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle className="font-serif text-xl font-medium">{editando ? "Editar cadastro" : "Novo paciente"}</DialogTitle>
          <DialogDescription>Use só o necessário. Um pseudônimo serve como nome.</DialogDescription>
        </DialogHeader>
        <form ref={formulario} onSubmit={enviar} className="flex flex-col gap-5" noValidate>
          <div className="grid gap-4 sm:grid-cols-2">
            <Campo rotulo="Nome (ou pseudônimo)" campo="nome" erro={erroDe("nome")} className="sm:col-span-2">
              {(id, d) => <Input id={id} aria-describedby={d} value={f.nome} onChange={(e) => mudar("nome", e.target.value)} autoFocus autoComplete="off" />}
            </Campo>
            <Campo rotulo="Contato (opcional)">
              {(id) => <Input id={id} placeholder="Telefone ou e-mail" value={f.contato} onChange={(e) => mudar("contato", e.target.value)} autoComplete="off" />}
            </Campo>
            <Campo rotulo="Modalidade">
              {(id) => (
                <ToggleGroup
                  id={id}
                  type="single"
                  variant="outline"
                  className="w-full"
                  aria-label="Modalidade"
                  value={f.modalidade}
                  onValueChange={(v) => v && mudar("modalidade", v as Paciente["modalidade"])}
                >
                  {[...MODALIDADES].reverse().map((o) => (
                    <ToggleGroupItem key={o} value={o} className="flex-1">
                      {ROTULO_MODALIDADE[o]}
                    </ToggleGroupItem>
                  ))}
                </ToggleGroup>
              )}
            </Campo>
          </div>

          {!editando && (
            <fieldset className="flex flex-col gap-4 rounded-lg border p-4">
              <div className="flex items-center justify-between gap-3">
                <legend className="contents">
                  <Label htmlFor="com-grade" className="text-sm font-medium">
                    Horário fixo
                  </Label>
                </legend>
                <Switch id="com-grade" checked={comGrade} onCheckedChange={setComGrade} />
              </div>
              {comGrade && <CamposGrade grade={grade} aoMudar={setGrade} erro={erro} />}
            </fieldset>
          )}

          <div className="flex flex-col gap-4">
            {!editando && (
              <button
                type="button"
                aria-expanded={detalhes}
                onClick={() => setDetalhes((v) => !v)}
                className="flex min-h-9 items-center justify-between gap-3 rounded-md text-left text-sm"
              >
                <span className="min-w-0">
                  <span className="block font-medium">Mais detalhes</span>
                  {!detalhes && (
                    <span className="block truncate text-xs text-muted-foreground">
                      {[f.apelido, ROTULO_ORIGEM[f.origem], f.inicioEm === hoje ? "começa hoje" : f.inicioEm && `desde ${fmt(new Date(f.inicioEm + "T12:00:00"), "d/MM/yyyy")}`, nomeFuso(f.fuso)]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  )}
                </span>
                <ChevronDown className={cn("size-4 shrink-0 text-muted-foreground transition-transform", detalhes && "rotate-180")} aria-hidden />
              </button>
            )}
            {detalhes && (
              <div className="grid gap-4 sm:grid-cols-2">
                <Campo rotulo="Iniciais" campo="apelido" erro={erroDe("apelido")} ajuda="Aparecem no modo discreto">
                  {(id, d) => (
                    <Input
                      id={id}
                      aria-describedby={d}
                      value={f.apelido}
                      maxLength={24}
                      onChange={(e) => {
                        setApelidoManual(true);
                        mudar("apelido", e.target.value);
                      }}
                      autoComplete="off"
                    />
                  )}
                </Campo>
                <Campo rotulo="Origem">
                  {(id) => <SeletorSimples id={id} valor={f.origem} aoMudar={(v) => mudar("origem", v)} opcoes={ORIGENS.map((o) => [o, ROTULO_ORIGEM[o]] as const)} />}
                </Campo>
                <Campo rotulo="Início" campo="inicioEm" erro={erroDe("inicioEm")}>
                  {(id, d) => <Input id={id} aria-describedby={d} type="date" value={f.inicioEm} onChange={(e) => mudar("inicioEm", e.target.value)} />}
                </Campo>
                <Campo rotulo="Fuso do paciente">
                  {(id) => <SeletorSimples id={id} valor={f.fuso} aoMudar={(v) => mudar("fuso", v)} opcoes={opcoesFuso(f.fuso)} />}
                </Campo>
                {editando && (
                  <Campo rotulo="Status" ajuda={f.status !== "ativo" && paciente?.status === "ativo" ? "As sessões futuras agendadas serão removidas." : undefined}>
                    {(id, d) => (
                      <div aria-describedby={d}>
                        <SeletorSimples id={id} valor={f.status} aoMudar={(v) => mudar("status", v)} opcoes={STATUS_PACIENTE.map((o) => [o, ROTULO_STATUS[o]] as const)} />
                      </div>
                    )}
                  </Campo>
                )}
              </div>
            )}
          </div>

          {erro && !erro.campo && (
            <p className="text-sm text-destructive" role="alert">
              {erro.texto}
            </p>
          )}

          {/* Sempre à vista: no celular o formulário rola, os botões não. */}
          <DialogFooter className="sticky -bottom-6 z-10 -mx-6 -mb-6 flex-row border-t bg-background px-6 py-4 max-sm:[&>button]:flex-1">
            <Button type="button" variant="outline" onClick={aoFechar}>
              Cancelar
            </Button>
            <Button type="submit" disabled={enviando}>
              {enviando ? "Salvando…" : editando ? "Salvar" : "Cadastrar"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
