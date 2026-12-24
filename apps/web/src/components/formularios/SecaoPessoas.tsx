import { useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, Trash2, UsersRound } from "lucide-react";
import { DIAS_CONVITE, PAPEIS, ROTULO_PAPEL, type Convite, type Membro, type Papel } from "@consultorio/shared";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useAvisos } from "@/app/avisos";
import { usePreferencias } from "@/app/preferencias";
import { useSessao } from "@/app/sessao";
import { api } from "@/lib/api";
import { fmt, noFuso } from "@/lib/datas";
import { Campo, DialogoConfirmacao, SeletorSimples } from "./campos";

const AJUDA_PAPEL: Record<Papel, string> = {
  dono: "Faz tudo, inclusive convidar pessoas e excluir pacientes.",
  profissional: "Atende e registra: pacientes, sessões, notas e finanças.",
  suporte: "Só consulta. Não lê notas nem prontuários.",
};

/** Quem faz parte do consultório e os convites em aberto. Só para o dono, e só com login. */
export function SecaoPessoas() {
  const { sessao, simulado } = useSessao();
  if (simulado || sessao?.papel !== "dono") return null;
  return <Pessoas />;
}

function Pessoas() {
  const qc = useQueryClient();
  const { avisar, avisarErro } = useAvisos();
  const { fusoPrincipal } = usePreferencias();
  const membros = useQuery({ queryKey: ["membros"], queryFn: () => api<Membro[]>("GET", "/membros") });
  const convites = useQuery({ queryKey: ["convites"], queryFn: () => api<Convite[]>("GET", "/convites") });
  const [email, setEmail] = useState("");
  const [papel, setPapel] = useState<Papel>("profissional");
  const [link, setLink] = useState<{ email: string; url: string } | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [remover, setRemover] = useState<Membro | null>(null);
  const recarregar = () => Promise.all([qc.invalidateQueries({ queryKey: ["membros"] }), qc.invalidateQueries({ queryKey: ["convites"] })]);

  const convidar = async (e: FormEvent) => {
    e.preventDefault();
    setErro(null);
    try {
      const r = await api<{ token: string }>("POST", "/convites", { email, papel });
      setLink({ email: email.trim(), url: `${window.location.origin}/convite/${r.token}` });
      setEmail("");
      await recarregar();
    } catch (err) {
      setErro(err instanceof Error ? err.message : "Não foi possível convidar.");
    }
  };

  return (
    <Card>
      <CardHeader className="border-b">
        <CardTitle className="flex items-center gap-2 font-serif text-lg font-medium">
          <UsersRound className="size-4 text-muted-foreground" aria-hidden /> Pessoas
        </CardTitle>
        <CardDescription>Só entra quem for convidado.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <ul className="divide-y rounded-lg border text-sm">
          {membros.data?.map((m) => (
            <li key={m.usuarioId} className="flex items-center gap-3 px-3 py-2.5">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate font-medium">
                  {m.nome}
                  {m.voce && <span className="font-normal text-muted-foreground"> (você)</span>}
                </span>
                <span className="truncate text-xs text-muted-foreground">{m.email}</span>
              </span>
              <span className="text-xs text-muted-foreground">{ROTULO_PAPEL[m.papel]}</span>
              {!m.voce && (
                <Button size="icon" variant="ghost" aria-label={`Remover ${m.nome}`} onClick={() => setRemover(m)}>
                  <Trash2 aria-hidden />
                </Button>
              )}
            </li>
          ))}
          {convites.data?.map((c) => (
            <li key={c.id} className="flex items-center gap-3 px-3 py-2.5">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{c.email}</span>
                <span className="text-xs text-muted-foreground">Convite até {fmt(noFuso(c.expiraEm, fusoPrincipal), "dd/MM")}</span>
              </span>
              <span className="text-xs text-muted-foreground">{ROTULO_PAPEL[c.papel]}</span>
              <Button size="icon" variant="ghost" aria-label={`Cancelar o convite de ${c.email}`} onClick={() => api("DELETE", `/convites/${c.id}`).then(recarregar).catch(avisarErro)}>
                <Trash2 aria-hidden />
              </Button>
            </li>
          ))}
        </ul>

        <form onSubmit={convidar} className="flex flex-col gap-3" noValidate>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <Campo rotulo="E-mail" className="flex-1">
              {(id) => <Input id={id} type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />}
            </Campo>
            <Campo rotulo="Papel" className="sm:w-44">
              {(id) => <SeletorSimples id={id} valor={papel} aoMudar={setPapel} opcoes={PAPEIS.map((p) => [p, ROTULO_PAPEL[p]] as const)} />}
            </Campo>
            <Button type="submit" disabled={!email.includes("@")}>
              Convidar
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">{AJUDA_PAPEL[papel]}</p>
          {erro && (
            <p className="text-sm text-destructive" role="alert">
              {erro}
            </p>
          )}
        </form>

        {link && (
          <div className="flex flex-col gap-2 rounded-lg border bg-muted/40 p-3 text-sm" role="status">
            <p>
              Mande este link para <span className="font-medium break-all">{link.email}</span>. Vale {DIAS_CONVITE} dias, uma vez, e não aparece de novo.
            </p>
            <div className="flex gap-2">
              <Input readOnly value={link.url} aria-label="Link do convite" onFocus={(e) => e.target.select()} className="font-mono text-xs" />
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  navigator.clipboard.writeText(link.url).then(
                    () => avisar("Link copiado."),
                    () => avisarErro(new Error("Não deu para copiar. Selecione o link e copie.")),
                  )
                }
              >
                <Copy aria-hidden /> Copiar
              </Button>
            </div>
          </div>
        )}
      </CardContent>
      <DialogoConfirmacao
        aberto={!!remover}
        aoFechar={() => setRemover(null)}
        titulo={`Remover ${remover?.nome ?? ""}?`}
        descricao="A pessoa perde o acesso na hora. O que ela registrou continua no consultório."
        rotuloConfirmar="Remover"
        destrutivo
        aoConfirmar={async () => {
          await api("DELETE", `/membros/${remover!.usuarioId}`);
          setRemover(null);
          await recarregar();
        }}
      />
    </Card>
  );
}
