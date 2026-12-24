/**
 * Traz dados para o Postgres pela linha de comando:
 *
 *   pnpm importar data/consultorio.db                 banco SQLite da versão anterior
 *   pnpm importar caminho/do/backup.cofre             pede a senha (ou CONSULTORIO_SENHA_BACKUP)
 *   pnpm importar data/backups/antes-de-…json.gz      desfaz uma importação
 *
 * Se já houver pacientes, exige --substituir. Sempre guarda uma cópia do banco atual antes.
 */
import fs from "node:fs";
import path from "node:path";
import { Writable } from "node:stream";
import { createInterface } from "node:readline/promises";
import { gunzipSync } from "node:zlib";
import { lerCofre, substituirTudo } from "./backup";
import { noConsultorio } from "./db/conexao";
import type { Despejo } from "./despejo";
import { bancoAtual, contarPacientes, fecharBanco } from "./estado";
import { SenhaOuArquivoInvalido } from "./infra/cofre";
import { lerArquivoSqlite } from "./legado";
import { CONSULTORIO_LOCAL, ErroDominio } from "./servico";

/** Pergunta sem mostrar o que é digitado. */
async function pedirSenha(): Promise<string> {
  if (process.env.CONSULTORIO_SENHA_BACKUP) return process.env.CONSULTORIO_SENHA_BACKUP;
  process.stdout.write("Senha do backup: ");
  const mudo = new Writable({ write: (_c, _e, ok) => ok() });
  const rl = createInterface({ input: process.stdin, output: mudo, terminal: true });
  try {
    return await rl.question("");
  } finally {
    rl.close();
    process.stdout.write("\n");
  }
}

async function ler(arquivo: string): Promise<Despejo> {
  if (arquivo.endsWith(".cofre")) return lerCofre(arquivo, await pedirSenha());
  if (arquivo.endsWith(".json.gz")) return JSON.parse(gunzipSync(fs.readFileSync(arquivo)).toString("utf8")) as Despejo;
  return lerArquivoSqlite(arquivo);
}

async function principal() {
  const args = process.argv.slice(2).filter((a) => a !== "--");
  const informado = args.find((a) => !a.startsWith("--"));
  if (!informado) throw new ErroDominio(400, "Uso: pnpm importar <arquivo .db, .cofre ou .json.gz> [--substituir]");
  // O pnpm roda dentro de apps/api; INIT_CWD é a pasta de onde o comando foi chamado.
  const arquivo = path.resolve(process.env.INIT_CWD ?? process.cwd(), informado);
  if (!fs.existsSync(arquivo)) throw new ErroDominio(404, `Arquivo não encontrado: ${arquivo}`);
  const { db } = await bancoAtual();
  const pacientes = () => noConsultorio(db, CONSULTORIO_LOCAL, contarPacientes);
  const antes = await pacientes();
  if (antes > 0 && !args.includes("--substituir")) {
    throw new ErroDominio(409, `O banco já tem ${antes} paciente(s). Para trocar tudo pelo arquivo, rode de novo com --substituir.`);
  }
  const d = await ler(arquivo);
  const copia = await substituirTudo(db, d);
  console.log(`Importado: ${await pacientes()} paciente(s), ${d.tabelas.sessoes?.length ?? 0} sessões, ${d.tabelas.notas?.length ?? 0} notas, ${d.tabelas.pagamentos?.length ?? 0} pagamentos.`);
  console.log(`Cópia do banco anterior: ${copia}`);
}

principal()
  .catch((e: unknown) => {
    // SIGILO: erro inesperado sai só com o tipo (a mensagem pode ter dados).
    const conhecido = e instanceof ErroDominio || e instanceof SenhaOuArquivoInvalido;
    console.error(conhecido ? e.message : `Erro inesperado (${e instanceof Error ? e.name : "?"}). Nada foi importado.`);
    process.exitCode = 1;
  })
  .finally(() => fecharBanco());
