import { useState } from "react";
import { FlaskConical } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAvisos } from "@/app/avisos";
import { useDados } from "@/app/dados";

/** Preenche o banco vazio com dados inventados. Só existe na versão local. */
export function BotaoFicticios({ rotulo = "Carregar dados fictícios" }: { rotulo?: string }) {
  const { mutar } = useDados();
  const { avisar, avisarErro } = useAvisos();
  const [enviando, setEnviando] = useState(false);
  return (
    <Button
      variant="outline"
      disabled={enviando}
      onClick={() => {
        setEnviando(true);
        mutar("POST", "/dados-ficticios")
          .then(() => avisar("Dados fictícios carregados."))
          .catch(avisarErro)
          .finally(() => setEnviando(false));
      }}
    >
      <FlaskConical aria-hidden /> {rotulo}
    </Button>
  );
}
