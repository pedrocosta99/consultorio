import { abrir, expect, semViolacoesA11y, test } from "./fixtures";

test("consultório vazio: os primeiros passos levam ao cadastro e podem ser dispensados", async ({ page }) => {
  await abrir(page, "/?mock=vazio");
  await expect(page.getByRole("heading", { name: "Cadastre um paciente" })).toBeVisible();
  await expect(page.getByText("Receita do mês", { exact: true })).toHaveCount(0);
  await semViolacoesA11y(page);
  await page.getByRole("button", { name: "Cadastrar paciente" }).click();
  await expect(page.getByRole("dialog", { name: "Novo paciente" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Dispensar" }).click();
  await expect(page.getByText("Primeiros passos")).toHaveCount(0);
  await abrir(page, "/?mock=vazio");
  await expect(page.getByText("Receita do mês", { exact: true })).toBeVisible();
  await expect(page.getByText("Primeiros passos")).toHaveCount(0);
});

test("com paciente e sem sessão: o segundo passo é o atual", async ({ page }) => {
  await page.route(/\/api\/sessoes(\?|$)/, (r) => r.fulfill({ json: { itens: [], proximo: null } }));
  await abrir(page, "/");
  await expect(page.locator('[aria-current="step"]')).toContainText("Marque as sessões");
  await page.getByRole("button", { name: "Marcar sessão" }).click();
  await expect(page.getByRole("dialog", { name: "Sessão avulsa" })).toBeVisible();
});

test("consultório em uso: sem primeiros passos", async ({ page }) => {
  await abrir(page, "/");
  await expect(page.getByText("Sessões hoje")).toBeVisible();
  await expect(page.getByText("Primeiros passos")).toHaveCount(0);
});
