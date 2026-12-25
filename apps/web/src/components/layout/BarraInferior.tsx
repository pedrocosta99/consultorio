import { NavLink } from "react-router";
import { Menu } from "lucide-react";
import { cn } from "@/lib/utils";
import { NAVEGACAO } from "./navegacao";

/** As telas do dia a dia; o resto fica em "Mais" (a gaveta). */
const PRINCIPAIS = ["/", "/agenda", "/pacientes", "/a-receber"];
const ITENS = NAVEGACAO.filter((n) => PRINCIPAIS.includes(n.rota));

const ESTILO = "flex min-h-14 flex-1 flex-col items-center justify-center gap-1 text-xs font-medium text-muted-foreground";

/** Navegação ao alcance do polegar, só no celular. */
export function BarraInferior({ aoAbrirMenu }: { aoAbrirMenu: () => void }) {
  return (
    <nav aria-label="Telas principais" className="fixed inset-x-0 bottom-0 z-30 flex border-t bg-background pb-[env(safe-area-inset-bottom)] sm:hidden">
      {ITENS.map(({ rota, rotulo, icone: Icone }) => (
        <NavLink key={rota} to={rota} end={rota === "/"} className={({ isActive }) => cn(ESTILO, isActive && "text-primary")}>
          {({ isActive }) => (
            <>
              <span className={cn("rounded-full px-3 py-0.5", isActive && "bg-secondary")}>
                <Icone className="size-5" aria-hidden />
              </span>
              {rotulo}
            </>
          )}
        </NavLink>
      ))}
      <button type="button" onClick={aoAbrirMenu} className={ESTILO}>
        <span className="px-3 py-0.5">
          <Menu className="size-5" aria-hidden />
        </span>
        Mais
      </button>
    </nav>
  );
}
