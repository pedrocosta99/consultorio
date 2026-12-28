import { abrir, expect, test } from "./fixtures";

test("ficha carregando não diz que o paciente não existe", async ({ page }) => {
  await page.goto("/pacientes/p07?mock=carregando");
  await expect(page.getByLabel("Carregando ficha")).toBeVisible();
  await expect(page.getByText("Paciente não encontrado")).toHaveCount(0);
});

test("menu Novo abre o lançamento de entrada ou saída", async ({ page }) => {
  await abrir(page, "/");
  await page.getByRole("button", { name: "Novo", exact: true }).click();
  await page.getByRole("menuitem", { name: "Entrada ou saída" }).click();
  await expect(page.getByRole("dialog", { name: "Novo lançamento" })).toBeVisible();
});

test("celular: a barra de baixo troca de tela e abre o resto do menu", { tag: "@celular" }, async ({ page }, info) => {
  test.skip(!info.project.name.startsWith("mobile"), "só no celular");
  await abrir(page, "/");
  const barra = page.getByRole("navigation", { name: "Telas principais" });
  await barra.getByRole("link", { name: "Agenda" }).click();
  await expect(page).toHaveURL(/\/agenda/);
  await barra.getByRole("button", { name: "Mais" }).click();
  await page.getByRole("dialog").getByRole("link", { name: "Finanças" }).click();
  await expect(page).toHaveURL(/\/financas/);
});
