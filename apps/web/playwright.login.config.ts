import path from "node:path";
import { defineConfig } from "@playwright/test";

/**
 * Login de ponta a ponta (`pnpm test:login`): emulador do Firebase Auth, API com login e web,
 * em portas próprias. O banco é um Postgres embutido em data/e2e-login, recriado a cada rodada;
 * o primeiro convite sai do `pnpm convidar`, como na vida real.
 */
const PASTA = path.resolve(import.meta.dirname, "../../data/e2e-login");
export const ARQUIVO_CONVITE = path.join(PASTA, "convite.txt");
const WEB = "http://127.0.0.1:5175";
const api = { DATABASE_URL: `pglite:${PASTA}/bd`, CONSULTORIO_DADOS: PASTA, FIREBASE_PROJETO: "demo-e2e", FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9199", API_PORT: "8799", CONSULTORIO_URL: WEB };

export default defineConfig({
  testDir: "e2e-login",
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: { baseURL: WEB, locale: "pt-BR", timezoneId: "America/Sao_Paulo", viewport: { width: 1280, height: 900 } },
  webServer: [
    {
      command: "pnpm dlx firebase-tools@15.38.1 emulators:start --only auth --project demo-e2e --config e2e-login/firebase.json",
      url: "http://127.0.0.1:9199",
      timeout: 90_000,
    },
    {
      command: `rm -rf "${PASTA}" && mkdir -p "${PASTA}" && pnpm --silent --filter @consultorio/api convidar ana@exemplo.com > "${ARQUIVO_CONVITE}" && pnpm --filter @consultorio/api exec tsx src/index.ts`,
      url: "http://127.0.0.1:8799/api/health",
      env: api,
      timeout: 60_000,
    },
    { command: "pnpm exec vite --port 5175 --strictPort", url: WEB, env: { API_PORT: "8799", WEB_PORT: "5175" }, timeout: 60_000 },
  ],
});
