import { FlaskConical } from "lucide-react";
import { useSessao } from "@/app/sessao";
import { cn } from "@/lib/utils";

/** Faixa da versão de teste online. Não fecha: quem testa precisa lembrar sempre. */
export function AvisoTeste({ className }: { className?: string }) {
  const { teste } = useSessao();
  if (!teste) return null;
  return (
    <p role="note" className={cn("flex items-center justify-center gap-2 bg-primary px-4 py-1.5 text-center text-xs font-medium text-primary-foreground", className)}>
      <FlaskConical className="size-3.5 shrink-0" aria-hidden />
      Ambiente de teste: use só dados fictícios
    </p>
  );
}
