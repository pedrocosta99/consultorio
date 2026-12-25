import { useEffect, useState, type FormEvent } from "react";
import { lerCentavos, type Moeda, type Ocorrencia } from "@consultorio/shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAvisos } from "@/app/avisos";
import { useDados } from "@/app/dados";
import { valorHabitual } from "@/lib/pacientes";
import { Campo, CampoDinheiro, SeletorSimples, textoDeDinheiro } from "@/components/formularios/campos";

/** Transforma um compromisso (só a ocorrência aberta) em sessão de um paciente. */
export function DialogoVincular({ ocorrencia: o, aoFechar, aoConcluir }: { ocorrencia: Ocorrencia | null; aoFechar: () => void; aoConcluir: (sessaoId: string) => void }) {
  const { pacientes, contratos, sessoes, nomeExibicao, mutar } = useDados();
  const { avisar } = useAvisos();
  const [pacienteId, setPacienteId] = useState("");
  const [valor, setValor] = useState<{ texto: string; moeda: Moeda }>({ texto: "", moeda: "BRL" });
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    if (!o) return;
    setPacienteId("");
    setValor({ texto: "", moeda: "BRL" });
    setErro(null);
  }, [o]);

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    if (!o) return;
    if (!pacienteId) return setErro("Escolha o paciente.");
    const centavos = lerCentavos(valor.texto || "0");
    if (centavos === null) return setErro("Valor inválido.");
    setErro(null);
    setEnviando(true);
    try {
      const { id } = await mutar<{ id: string }>("POST", `/compromissos/${o.compromissoId}/vincular`, { data: o.data, pacienteId, valor: { centavos, moeda: valor.moeda } });
      avisar("Agora é uma sessão do paciente.");
      aoConcluir(id);
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Não foi possível vincular.");
    } finally {
      setEnviando(false);
    }
  };

  return (
    <Dialog open={o !== null} onOpenChange={(v) => !v && aoFechar()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="font-serif text-xl font-medium">Vincular a um paciente</DialogTitle>
          <DialogDescription>
            “{o?.titulo}” vira uma sessão, com nota, falta e pagamento.{o?.recorrente && " Só neste dia: as outras repetições continuam como estão."}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={enviar} className="flex flex-col gap-4" noValidate>
          <Campo rotulo="Paciente">
            {(id) => (
              <SeletorSimples
                id={id}
                valor={pacienteId}
                aoMudar={(v) => {
                  setPacienteId(v);
                  setValor(textoDeDinheiro(valorHabitual(contratos, sessoes, v)?.valor));
                }}
                opcoes={pacientes.filter((p) => p.status === "ativo" || p.status === "pausa").map((p) => [p.id, nomeExibicao(p)] as const)}
              />
            )}
          </Campo>
          <Campo rotulo="Valor" ajuda="Zero para sessão sem cobrança.">{(id, d) => <CampoDinheiro id={id} descricaoId={d} valor={valor} aoMudar={setValor} />}</Campo>
          {erro && (
            <p className="text-sm text-destructive" role="alert">
              {erro}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={aoFechar}>
              Cancelar
            </Button>
            <Button type="submit" disabled={enviando}>
              {enviando ? "Salvando…" : "Vincular"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
