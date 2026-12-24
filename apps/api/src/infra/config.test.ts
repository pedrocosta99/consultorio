import { describe, expect, it } from "vitest";
import { lerConfig, urlBanco } from "./config";

describe("config por ambiente", () => {
  it("padrão: loopback na 8787", () => {
    expect(lerConfig({})).toEqual({ host: "127.0.0.1", porta: 8787, web: null, container: false });
  });
  it("Cloud Run: PORT manda", () => {
    expect(lerConfig({ PORT: "8080", API_PORT: "9999", HOST: "0.0.0.0", CONSULTORIO_CONTAINER: "1" })).toMatchObject({ porta: 8080, host: "0.0.0.0" });
  });
  it("fora do container, recusa escutar na rede", () => {
    expect(() => lerConfig({ HOST: "0.0.0.0" })).toThrow(/loopback/);
  });
});

describe("endereço do banco", () => {
  it("padrão e loopback passam; outra máquina, só no container", () => {
    expect(new URL(urlBanco({})).hostname).toBe("127.0.0.1");
    expect(urlBanco({ DATABASE_URL: "pglite:memoria" })).toBe("pglite:memoria");
    expect(() => urlBanco({ DATABASE_URL: "postgres://banco.exemplo.com/x" })).toThrow(/outra máquina/);
    expect(() => urlBanco({ DATABASE_URL: "postgres://localhost/x?host=banco.exemplo.com" })).toThrow(/outra máquina/);
    expect(urlBanco({ DATABASE_URL: "postgres://db/x", CONSULTORIO_CONTAINER: "1" })).toBe("postgres://db/x");
  });
});
