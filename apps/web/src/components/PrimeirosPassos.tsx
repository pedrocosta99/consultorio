import { useState } from "react";
import { Link } from "react-router";
import { CalendarDays, CalendarPlus, Check, UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useDados } from "@/app/dados";
import { usePreferencias } from "@/app/preferencias";
import { useSessao } from "@/app/sessao";
import { BotaoFicticios } from "@/components/BotaoFicticios";
import { DialogoPaciente } from "@/components/formularios/DialogoPaciente";
import { DialogoSessao } from "@/components/formularios/DialogoSessao";
import { cn } from "@/lib/utils";

/**
 * O que falta para o consultório estar em uso. Os passos saem dos próprios dados: nada
 * para marcar à mão. Some quando tudo foi feito, se a pessoa dispensar, ou para quem só consulta.
 */
export function usePrimeirosPassos() {
  const { pacientes, arquivados, sessoes, carregando } = useDados();
  const { guiaDispensado } = usePreferencias();
  const { sessao } = useSessao();
  const temPaciente = pacientes.length + arquivados.length > 0;
  const temSessao = sessoes.length > 0;
  const temRegistro = sessoes.some((s) => s.estado !== "agendada" && s.estado !== "remarcada");
  const feitos = [temPaciente, temSessao, temRegistro];
  return { feitos, temPaciente, visivel: !carregando && !guiaDispensado && sessao?.papel !== "suporte" && feitos.includes(false) };
}

export function PrimeirosPassos() {
  const { feitos, temPaciente } = usePrimeirosPassos();
  const { atualizar } = usePreferencias();
  const { naNuvem } = useSessao();
  const [dialogo, setDialogo] = useState<"paciente" | "sessao" | null>(null);
  const atual = feitos.indexOf(false);

  const passos = [
    {
      titulo: "Cadastre um paciente",
      texto: "Um pseudônimo já serve. Com um horário fixo, as sessões entram sozinhas na agenda.",
      acao: (
        <Button onClick={() => setDialogo("paciente")}>
          <UserPlus aria-hidden /> Cadastrar paciente
        </Button>
      ),
    },
    {
      titulo: "Marque as sessões",
      texto: "Sem horário fixo? Marque uma ou várias datas livres de uma vez.",
      acao: (
        <Button onClick={() => setDialogo("sessao")}>
          <CalendarPlus aria-hidden /> Marcar sessão
        </Button>
      ),
    },
    {
      titulo: "Registre a primeira sessão",
      texto: "Depois de atender, toque em Realizada ou Falta, aqui no Painel ou na agenda. Dali saem a cobrança e a nota.",
      acao: (
        <Button asChild>
          <Link to="/agenda">
            <CalendarDays aria-hidden /> Abrir agenda
          </Link>
        </Button>
      ),
    },
  ];

  return (
    <Card className="mb-6 gap-0 py-0">
      <CardHeader className="flex flex-row items-center justify-between gap-3 border-b px-5 py-3">
        <CardTitle className="font-serif text-lg font-medium">Primeiros passos</CardTitle>
        <Button variant="ghost" size="sm" onClick={() => atualizar({ guiaDispensado: true })}>
          Dispensar
        </Button>
      </CardHeader>
      <CardContent className="p-0">
        <ol className="divide-y">
          {passos.map((p, i) => {
            const feito = feitos[i]!;
            return (
              <li key={p.titulo} className="flex gap-4 px-5 py-4" aria-current={i === atual ? "step" : undefined}>
                <span
                  className={cn(
                    "flex size-7 shrink-0 items-center justify-center rounded-full border text-sm font-medium",
                    feito ? "border-transparent bg-secondary text-secondary-foreground" : i === atual ? "border-primary text-primary" : "text-muted-foreground",
                  )}
                >
                  {feito ? <Check className="size-4" aria-hidden /> : i + 1}
                  {feito && <span className="sr-only">Feito</span>}
                </span>
                <div className="min-w-0 flex-1">
                  <h2 className={cn("pt-0.5 font-sans text-sm font-medium tracking-normal", feito && "text-muted-foreground")}>{p.titulo}</h2>
                  {!feito && <p className="mt-1 text-sm text-muted-foreground">{p.texto}</p>}
                  {i === atual && <div className="mt-3">{p.acao}</div>}
                </div>
              </li>
            );
          })}
        </ol>
        {!temPaciente && !naNuvem && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t px-5 py-4">
            <p className="text-sm text-muted-foreground">Prefere olhar antes? Explore com pacientes inventados.</p>
            <BotaoFicticios rotulo="Usar dados fictícios" />
          </div>
        )}
      </CardContent>
      <DialogoPaciente aberto={dialogo === "paciente"} aoFechar={() => setDialogo(null)} />
      <DialogoSessao aberto={dialogo === "sessao"} aoFechar={() => setDialogo(null)} />
    </Card>
  );
}
