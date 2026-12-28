import { useMemo, useState, type FormEvent } from "react";
import { Plus, X } from "lucide-react";
import { lerCentavos, MAX_SESSOES_DE_UMA_VEZ, sessoesAvulsasSchema, somarDiasCivil, type Moeda } from "@consultorio/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useAvisos } from "@/app/avisos";
import { useDados } from "@/app/dados";
import { usePreferencias } from "@/app/preferencias";
import { chaveDia, fmt, hora, instanteEm, nomeFuso, noFuso } from "@/lib/datas";
import { iniciosDasSessoes, type DataHora } from "@/lib/sessoesAvulsas";
import { valorHabitual } from "@/lib/pacientes";
import { REPETICOES, type Repeticao } from "./FormCompromisso";
import { Campo, CampoDinheiro, SeletorSimples, textoDeDinheiro } from "./campos";

export interface SessaoInicial {
  /** "yyyy-MM-dd" */
  data: string;
  /** "HH:mm" no fuso principal */
  horario: string;
  /** Duração escolhida ao arrastar na agenda; sem ela, vale a do contrato. */
  duracaoMin?: number;
}

/**
 * Sessões fora do horário fixo: uma só, ou várias em dias e horas livres, com repetição
 * opcional. Valor e duração vêm do contrato vigente ou, sem contrato, da última sessão.
 * O estado começa do zero a cada montagem.
 */
export function FormSessao({
  pacienteId: fixo,
  inicial,
  aoConcluir,
  aoCancelar,
}: {
  pacienteId?: string;
  inicial?: SessaoInicial | null;
  aoConcluir: () => void;
  aoCancelar: () => void;
}) {
  const { pacientes, contratos, sessoes, mutar, nomeExibicao } = useDados();
  const { fusoPrincipal } = usePreferencias();
  const { avisar, avisarErro } = useAvisos();

  const doContrato = (id: string) => {
    const k = valorHabitual(contratos, sessoes, id);
    return { valor: textoDeDinheiro(k?.valor), duracao: String(inicial?.duracaoMin ?? k?.duracaoMin ?? 50) };
  };
  const [pacienteId, setPacienteId] = useState(fixo ?? "");
  const [datas, setDatas] = useState<DataHora[]>(() => [{ data: inicial?.data ?? chaveDia(new Date(), fusoPrincipal), horario: inicial?.horario ?? "" }]);
  const [repeticao, setRepeticao] = useState<Repeticao>("nao");
  const [ate, setAte] = useState(() => somarDiasCivil(inicial?.data ?? chaveDia(new Date(), fusoPrincipal), 8 * 7));
  const [duracao, setDuracao] = useState(() => (fixo ? doContrato(fixo).duracao : String(inicial?.duracaoMin ?? 50)));
  const [valor, setValor] = useState<{ texto: string; moeda: Moeda }>(() => (fixo ? doContrato(fixo).valor : { texto: "", moeda: "BRL" }));
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  const mudarData = (i: number, mudanca: Partial<DataHora>) => setDatas((l) => l.map((d, j) => (j === i ? { ...d, ...mudanca } : d)));
  const inicios = useMemo(
    () =>
      iniciosDasSessoes(datas, repeticao, ate).map(({ data, horario }) => {
        const [h, min] = horario.split(":").map(Number) as [number, number];
        return instanteEm(new Date(data + "T00:00:00"), h * 60 + min, fusoPrincipal).toISOString();
      }),
    [datas, repeticao, ate, fusoPrincipal],
  );

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setErro(null);
    if (!pacienteId) return setErro("Escolha o paciente.");
    if (datas.some((d) => !d.data || !d.horario)) return setErro("Informe data e hora.");
    if (repeticao !== "nao" && !ate) return setErro("Informe até quando repetir.");
    if (inicios.length === 0) return setErro("O fim da repetição não pode ser antes do início.");
    const centavos = lerCentavos(valor.texto || "0");
    if (centavos === null) return setErro("Valor inválido.");
    const r = sessoesAvulsasSchema.safeParse({
      pacienteId,
      inicios,
      duracaoMin: Number(duracao),
      valor: { centavos, moeda: valor.moeda },
    });
    if (!r.success) return setErro(r.error.issues[0]!.message);
    setEnviando(true);
    try {
      const { ids } = await mutar<{ ids: string[] }>("POST", "/sessoes/varias", r.data);
      avisar(ids.length === 1 ? "Sessão marcada na agenda." : `${ids.length} sessões marcadas na agenda.`, {
        duracaoMs: 8000,
        acao: { rotulo: "Desfazer", fazer: () => void mutar("POST", "/sessoes/excluir", { ids }).catch(avisarErro) },
      });
      aoConcluir();
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Não foi possível salvar.");
    } finally {
      setEnviando(false);
    }
  };

  const opcoes = pacientes.filter((p) => p.status === "ativo" || p.status === "pausa" || p.id === fixo);

  return (
    <form onSubmit={enviar} className="flex flex-col gap-4" noValidate>
      {!fixo && (
        <Campo rotulo="Paciente">
          {(id) => (
            <SeletorSimples
              id={id}
              valor={pacienteId}
              aoMudar={(v) => {
                setPacienteId(v);
                const k = doContrato(v);
                setValor(k.valor);
                setDuracao(k.duracao);
              }}
              opcoes={opcoes.map((p) => [p.id, nomeExibicao(p)] as const)}
            />
          )}
        </Campo>
      )}
      <div className="flex flex-col gap-2">
        <div className="grid grid-cols-[1fr_7.5rem] gap-3">
          <Campo rotulo="Data">{(id) => <Input id={id} type="date" value={datas[0]!.data} onChange={(e) => mudarData(0, { data: e.target.value })} />}</Campo>
          <Campo rotulo={`Hora (${nomeFuso(fusoPrincipal)})`}>
            {(id) => <Input id={id} type="time" step={900} value={datas[0]!.horario} onChange={(e) => mudarData(0, { horario: e.target.value })} />}
          </Campo>
        </div>
        {datas.slice(1).map((d, k) => {
          const i = k + 1;
          return (
            <div key={i} className="grid grid-cols-[1fr_7.5rem_2.25rem] items-center gap-3">
              <Input type="date" aria-label={`Outra data ${i}`} value={d.data} onChange={(e) => mudarData(i, { data: e.target.value })} />
              <Input type="time" step={900} aria-label={`Outro horário ${i}`} value={d.horario} onChange={(e) => mudarData(i, { horario: e.target.value })} />
              <Button type="button" variant="ghost" size="icon" aria-label={`Tirar a data ${i}`} onClick={() => setDatas((l) => l.filter((_, j) => j !== i))}>
                <X aria-hidden />
              </Button>
            </div>
          );
        })}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="self-start"
          disabled={datas.length >= 14}
          onClick={() => setDatas((l) => [...l, { data: l.at(-1)!.data ? somarDiasCivil(l.at(-1)!.data, 1) : "", horario: l.at(-1)!.horario }])}
        >
          <Plus aria-hidden /> Outra data e hora
        </Button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Campo rotulo="Repetição">
          {(id) => <SeletorSimples id={id} valor={repeticao} aoMudar={setRepeticao} opcoes={REPETICOES.filter(([r]) => r !== "dia")} />}
        </Campo>
        {repeticao !== "nao" && (
          <Campo rotulo="Até">{(id) => <Input id={id} type="date" value={ate} min={datas[0]!.data} onChange={(e) => setAte(e.target.value)} />}</Campo>
        )}
      </div>
      {inicios.length > 1 && (
        <p role="status" className="rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">
          {inicios.length > MAX_SESSOES_DE_UMA_VEZ ? (
            `São mais de ${MAX_SESSOES_DE_UMA_VEZ} sessões. Escolha um fim mais próximo.`
          ) : (
            <>
              <span className="font-medium text-foreground">{inicios.length} sessões:</span>{" "}
              {inicios.slice(0, 4).map((x) => `${fmt(noFuso(x, fusoPrincipal), "EEE d/MM")} às ${hora(x, fusoPrincipal)}`).join(", ")}
              {inicios.length > 4 && ` e mais ${inicios.length - 4}`}. Cada uma pode ser movida depois.
            </>
          )}
        </p>
      )}
      <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-3 sm:grid-cols-[minmax(0,1fr)_7.5rem]">
        <Campo rotulo="Valor" ajuda="Zero para sessão sem cobrança.">
          {(id, d) => <CampoDinheiro id={id} descricaoId={d} valor={valor} aoMudar={setValor} />}
        </Campo>
        <Campo rotulo="Duração (min)" className="max-sm:[&_label]:whitespace-nowrap max-sm:[&_label]:tracking-tight">
          {(id) => <Input id={id} type="number" min={5} max={240} step={5} inputMode="numeric" value={duracao} onChange={(e) => setDuracao(e.target.value)} />}
        </Campo>
      </div>
      {erro && (
        <p className="text-sm text-destructive" role="alert">
          {erro}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={aoCancelar}>
          Cancelar
        </Button>
        <Button type="submit" disabled={enviando}>
          {enviando ? "Salvando…" : inicios.length > 1 ? `Marcar ${inicios.length} sessões` : "Marcar sessão"}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Sessão fora da grade fixa, aberta pelo menu Novo e pela ficha do paciente. */
export function DialogoSessao({
  aberto,
  aoFechar,
  pacienteId,
  inicial,
}: {
  aberto: boolean;
  aoFechar: () => void;
  pacienteId?: string;
  inicial?: SessaoInicial | null;
}) {
  return (
    <Dialog open={aberto} onOpenChange={(v) => !v && aoFechar()}>
      <DialogContent className="max-h-[92dvh] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="font-serif text-xl font-medium">Sessão avulsa</DialogTitle>
          <DialogDescription>Fora do horário fixo: uma ou várias, em dias e horas livres.</DialogDescription>
        </DialogHeader>
        <FormSessao pacienteId={pacienteId} inicial={inicial} aoConcluir={aoFechar} aoCancelar={aoFechar} />
      </DialogContent>
    </Dialog>
  );
}
