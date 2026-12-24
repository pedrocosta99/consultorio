/** Grava o contrato em docs/openapi.json: `pnpm openapi`. contrato.test.ts cobra que esteja em dia. */
import fs from "node:fs";
import path from "node:path";
import { app } from "./app";
import { documentoOpenApi } from "./contrato";

const destino = path.resolve(import.meta.dirname, "../../../docs/openapi.json");
fs.writeFileSync(destino, JSON.stringify(documentoOpenApi(app), null, 2) + "\n");
console.log(`Contrato gravado em ${destino}`);
