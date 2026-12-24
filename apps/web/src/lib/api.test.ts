import { afterEach, describe, expect, it, vi } from "vitest";
import { apiTodas } from "./api";

afterEach(() => vi.unstubAllGlobals());

describe("lista paginada", () => {
  it("segue o cursor até acabar e junta as páginas na ordem", async () => {
    const pedidos: string[] = [];
    const paginas = [{ itens: [1, 2], proximo: "a+b" }, { itens: [3], proximo: "c" }, { itens: [], proximo: null }];
    vi.stubGlobal("fetch", async (url: string) => {
      pedidos.push(url);
      return new Response(JSON.stringify(paginas[pedidos.length - 1]));
    });
    expect(await apiTodas("/sessoes")).toEqual([1, 2, 3]);
    expect(pedidos).toEqual(["/api/sessoes?limite=1000", "/api/sessoes?limite=1000&cursor=a%2Bb", "/api/sessoes?limite=1000&cursor=c"]);
  });
});
