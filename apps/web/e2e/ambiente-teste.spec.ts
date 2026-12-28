import { abrir, expect, semViolacoesA11y, test } from "./fixtures";

/** Versão de teste online: a faixa fica à vista em todas as telas. */
test("faixa do ambiente de teste no app e na tela de entrar", { tag: "@celular" }, async ({ page }) => {
  await page.route("**/api/acesso", (r) => r.fulfill({ json: { modo: "local", teste: true } }));
  const faixa = page.getByRole("note").filter({ hasText: "use só dados fictícios" });
  await abrir(page, "/agenda");
  await page.mouse.wheel(0, 600);
  await expect(faixa).toBeInViewport();
  await semViolacoesA11y(page);
  await page.goto("/entrar?mock=deslogado");
  await expect(faixa).toBeInViewport();
  await semViolacoesA11y(page);
});

test("fora do ambiente de teste não há faixa", async ({ page }) => {
  await abrir(page, "/");
  await expect(page.getByText("use só dados fictícios")).toHaveCount(0);
});
