import { useEffect, useState } from "react";
import { Ban, CalendarClock, TriangleAlert, UserRound } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useAvisos } from "@/app/avisos";
import { useDados } from "@/app/dados";
import { FormCompromisso } from "@/components/formularios/FormCompromisso";
import { FormSessao, type SessaoInicial } from "@/components/formularios/DialogoSessao";

type Tipo = "sessao" | "compromisso" | "bloqueio";

const DESCRICAO: Record<Tipo, string> = {
  sessao: "Ligada a um paciente: uma ou várias, em dias e horas livres.",
  compromisso: "Supervisão, análise pessoal, grupo de estudo, reunião.",
  bloqueio: "Folga, férias ou horário pessoal: aparece só como ocupado.",
};

/**
 * Criar evento a partir da agenda (clique num horário vazio, arrastar ou atalho C),
 * como o cartão do Google Agenda: sessão, compromisso ou bloqueio.
 */
export function DialogoNovoEvento({ inicial, conflito, aoFechar }: { inicial: SessaoInicial | null; conflito?: string; aoFechar: () => void }) {
  const { mutar } = useDados();
  const { avisar } = useAvisos();
  const [tipo, setTipo] = useState<Tipo>("sessao");

  useEffect(() => {
    if (inicial) setTipo("sessao");
  }, [inicial]);

  return (
    <Dialog open={inicial !== null} onOpenChange={(v) => !v && aoFechar()}>
      <DialogContent className="max-h-[92dvh] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="font-serif text-xl font-medium">Novo evento</DialogTitle>
          <DialogDescription>{DESCRICAO[tipo]}</DialogDescription>
        </DialogHeader>
        {conflito && (
          <p role="status" className="flex items-start gap-2 rounded-lg border border-dashed px-3 py-2 text-xs text-muted-foreground">
            <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
            {conflito.replace(/^Atenção: s/, "S")}
          </p>
        )}
        <ToggleGroup
          type="single"
          variant="outline"
          value={tipo}
          onValueChange={(v) => v && setTipo(v as Tipo)}
          aria-label="Tipo de evento"
          className="w-full"
        >
          <ToggleGroupItem value="sessao" className="min-w-0 flex-1 gap-1.5 max-sm:px-1 max-sm:[&_svg]:hidden">
            <UserRound aria-hidden /> Sessão
          </ToggleGroupItem>
          <ToggleGroupItem value="compromisso" className="min-w-0 flex-1 gap-1.5 max-sm:px-1 max-sm:[&_svg]:hidden">
            <CalendarClock aria-hidden /> Compromisso
          </ToggleGroupItem>
          <ToggleGroupItem value="bloqueio" className="min-w-0 flex-1 gap-1.5 max-sm:px-1 max-sm:[&_svg]:hidden">
            <Ban aria-hidden /> Bloqueio
          </ToggleGroupItem>
        </ToggleGroup>
        {inicial &&
          (tipo === "sessao" ? (
            <FormSessao inicial={inicial} aoConcluir={aoFechar} aoCancelar={aoFechar} />
          ) : (
            <FormCompromisso
              key={tipo}
              inicial={{ tipo, data: inicial.data, horario: inicial.horario, duracaoMin: inicial.duracaoMin ?? (tipo === "bloqueio" ? 60 : 50) }}
              rotuloEnviar={tipo === "bloqueio" ? "Bloquear horário" : "Criar compromisso"}
              aoEnviar={async (v) => {
                await mutar("POST", "/compromissos", v);
                avisar(tipo === "bloqueio" ? "Horário bloqueado." : "Compromisso criado.");
                aoFechar();
              }}
              aoCancelar={aoFechar}
            />
          ))}
      </DialogContent>
    </Dialog>
  );
}
