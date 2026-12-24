/**
 * Emulador do Firebase Auth, com as contas guardadas em data/emulador ao sair.
 *
 *   node scripts/emulador.mjs                só o emulador
 *   node scripts/emulador.mjs <comando…>     também roda o comando, e encerra junto com ele
 *
 * O emulador fica num grupo de processos próprio e fora do concurrently, que repassa o Ctrl+C a
 * todos os descendentes: assim dá tempo de salvar as contas antes de encerrá-lo.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const HUB = "http://127.0.0.1:4400";
const pasta = path.resolve(import.meta.dirname, "../data/emulador");
const importar = fs.existsSync(path.join(pasta, "firebase-export-metadata.json")) ? ["--import", pasta] : [];

const filho = spawn("pnpm", ["dlx", "firebase-tools@15.38.1", "emulators:start", "--only", "auth", "--project", "demo-consultorio", ...importar], {
  cwd: path.resolve(import.meta.dirname, ".."),
  stdio: ["ignore", "inherit", "inherit"],
  detached: true,
});

const [comando, ...args] = process.argv.slice(2);
const junto = comando ? spawn(comando, args, { stdio: "inherit" }) : null;

let saindo = false;
async function sair() {
  if (saindo) return;
  saindo = true;
  if (junto && junto.exitCode === null && junto.signalCode === null) {
    const fim = new Promise((r) => junto.once("exit", r));
    junto.kill("SIGINT");
    await fim;
  }
  try {
    const r = await fetch(`${HUB}/_admin/export`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: pasta, initiatedBy: "scripts/emulador.mjs" }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    console.log("Contas do emulador guardadas em data/emulador.");
  } catch (e) {
    console.error("Não deu para guardar as contas do emulador:", e.cause?.code ?? e.message);
  }
  try {
    process.kill(-filho.pid, "SIGTERM");
  } catch {
    process.exit(0); // já tinha saído
  }
}
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, sair);
junto?.on("exit", sair);
filho.on("exit", (codigo) => {
  if (saindo) process.exit(0);
  // O emulador caiu sozinho (ex.: porta ocupada): encerra o resto também.
  saindo = true;
  junto?.kill("SIGINT");
  process.exit(codigo || 1);
});
