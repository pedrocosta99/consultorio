import { useState } from "react";
import { ArrowLeftRight, CalendarPlus, CircleDollarSign, Plus, StickyNote, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { DialogoLancamento } from "@/components/formularios/DialogoLancamento";
import { DialogoPagamento } from "@/components/formularios/DialogoPagamento";
import { DialogoPaciente } from "@/components/formularios/DialogoPaciente";
import { DialogoSessao } from "@/components/formularios/DialogoSessao";
import { SheetNota } from "@/components/notas/SheetNota";

export function MenuNovo() {
  const [dialogo, setDialogo] = useState<null | "paciente" | "pagamento" | "sessao" | "nota" | "lancamento">(null);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" className="gap-1.5" aria-label="Novo">
            <Plus aria-hidden />
            <span className="hidden sm:inline">Novo</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          <DropdownMenuItem onSelect={() => setDialogo("sessao")}>
            <CalendarPlus aria-hidden /> Sessão avulsa
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setDialogo("paciente")}>
            <UserPlus aria-hidden /> Paciente
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setDialogo("pagamento")}>
            <CircleDollarSign aria-hidden /> Pagamento
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setDialogo("nota")}>
            <StickyNote aria-hidden /> Nota
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setDialogo("lancamento")}>
            <ArrowLeftRight aria-hidden /> Entrada ou saída
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <DialogoPaciente aberto={dialogo === "paciente"} aoFechar={() => setDialogo(null)} />
      <DialogoPagamento aberto={dialogo === "pagamento"} aoFechar={() => setDialogo(null)} />
      <DialogoSessao aberto={dialogo === "sessao"} aoFechar={() => setDialogo(null)} />
      <DialogoLancamento aberto={dialogo === "lancamento"} aoFechar={() => setDialogo(null)} />
      <SheetNota aberto={dialogo === "nota"} aoFechar={() => setDialogo(null)} />
    </>
  );
}
