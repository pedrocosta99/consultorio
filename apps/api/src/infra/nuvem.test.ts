import { describe, expect, it } from "vitest";
import { Hono } from "hono";
import { cabecalhosSeguros } from "./cabecalhos";
import { ambienteDeTeste, opcoesBanco } from "./config";
import { enderecoDe } from "./limite";

describe("banco pela internet", () => {
  it("sempre com TLS e certificado conferido, mesmo que a URL peça menos", () => {
    for (const q of ["", "?sslmode=disable", "?sslmode=no-verify&channel_binding=require", "?ssl=0&uselibpqcompat=true&sslmode=require", "?sslrootcert=/tmp/x"]) {
      const o = opcoesBanco(`postgres://u:s@ep-x.sa-east-1.aws.neon.tech/bd${q}`);
      expect(o.ssl).toEqual({ rejectUnauthorized: true });
      expect(o.connectionString).not.toMatch(/ssl|libpq|channel/);
    }
    expect(opcoesBanco("postgres://u:s@127.0.0.1/bd?host=db.exemplo.com").ssl).toBeDefined();
  });
  it("na própria máquina e na rede do Docker, como está na URL", () => {
    for (const h of ["127.0.0.1:5433", "localhost", "[::1]", "db:5432"]) expect(opcoesBanco(`postgres://u:s@${h}/bd`).ssl).toBeUndefined();
    expect(opcoesBanco("postgres://u@localhost/bd?host=/run/postgres.sock").ssl).toBeUndefined();
  });
});

it("CONSULTORIO_AMBIENTE só aceita teste", () => {
  expect(ambienteDeTeste({})).toBe(false);
  expect(ambienteDeTeste({ CONSULTORIO_AMBIENTE: "teste" })).toBe(true);
  expect(() => ambienteDeTeste({ CONSULTORIO_AMBIENTE: "Teste" })).toThrow();
});

it("endereço de quem chama: no Cloud Run, só o que o Google acrescentou", () => {
  expect(enderecoDe("10.0.0.1", "1.2.3.4, 200.1.1.1", true)).toBe("200.1.1.1");
  expect(enderecoDe("127.0.0.1", "1.2.3.4", false)).toBe("127.0.0.1");
  expect(enderecoDe(undefined, undefined, true)).toBe("?");
});

it("cabeçalhos: com login na nuvem, só o app e o Firebase; HSTS só lá", async () => {
  const pedir = async (login: Parameters<typeof cabecalhosSeguros>[0]) => {
    const h = new Hono();
    h.use("*", cabecalhosSeguros(login));
    h.get("/", (c) => c.text("ok"));
    return (await h.request("/")).headers;
  };
  const nuvem = await pedir({ projeto: "p", chave: "k", dominio: "p.firebaseapp.com", emulador: null });
  const csp = nuvem.get("content-security-policy")!;
  expect(csp).toContain("frame-src https://p.firebaseapp.com");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).not.toContain("unsafe-eval");
  expect(nuvem.get("strict-transport-security")).toBeTruthy();
  const local = await pedir(null);
  expect(local.get("content-security-policy")).not.toContain("google");
  expect(local.get("strict-transport-security")).toBeNull();
});
