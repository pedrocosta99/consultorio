import { abrir, expect, semViolacoesA11y, test } from "./fixtures";

/** Nenhum destes testes grava no banco compartilhado: a API é simulada. */
test("novo paciente: só o essencial à vista, detalhes recolhidos", async ({ page }) => {
  await abrir(page, "/pacientes");
  await page.getByRole("button", { name: "Novo paciente" }).click();
  const d = page.getByRole("dialog", { name: "Novo paciente" });
  await d.getByLabel("Nome (ou pseudônimo)").fill("Dora Fictícia");
  await expect(d.getByLabel("Fuso do paciente")).toHaveCount(0);
  await expect(d.getByRole("button", { name: /Mais detalhes D\.F\. · Particular · começa hoje/ })).toBeVisible();
  await expect(d.getByRole("button", { name: "Cadastrar" })).toBeInViewport({ ratio: 1 });
  await expect(page).toHaveScreenshot("paciente-novo.png");
  await d.getByRole("button", { name: /Mais detalhes/ }).click();
  await expect(d.getByLabel("Iniciais")).toHaveValue("D.F.");
  await semViolacoesA11y(page);
});

test("novo paciente: o erro aparece no campo e leva o foco até ele", async ({ page }) => {
  await abrir(page, "/pacientes");
  await page.getByRole("button", { name: "Novo paciente" }).click();
  const d = page.getByRole("dialog");
  const cadastrar = d.getByRole("button", { name: "Cadastrar" });
  await cadastrar.click();
  await expect(d.getByRole("alert")).toHaveText("Informe o nome (ou um pseudônimo)");
  await expect(d.getByLabel("Nome (ou pseudônimo)")).toBeFocused();
  await d.getByLabel("Nome (ou pseudônimo)").fill("jô");
  await cadastrar.click();
  await expect(d.getByRole("alert")).toHaveText("Escolha ao menos um dia");
  await d.getByLabel("Terça").click();
  await cadastrar.click();
  await expect(d.getByRole("alert")).toHaveText("Informe o horário.");
  await expect(d.getByLabel("Horário", { exact: true })).toBeFocused();
  await d.getByLabel("Horário", { exact: true }).fill("10:00");
  await cadastrar.click();
  await expect(d.getByRole("alert")).toHaveText("Informe o valor da sessão.");
  await expect(d.getByLabel("Valor por sessão")).toBeFocused();
});

test("novo paciente: se o horário falhar, tentar de novo não duplica o cadastro", { tag: "@fluxo" }, async ({ page }) => {
  let criados = 0;
  let contratos = 0;
  await page.route("**/api/pacientes", (r) => (r.request().method() === "POST" ? (criados++, r.fulfill({ status: 201, json: { id: "p07" } })) : r.continue()));
  await page.route("**/api/pacientes/p07", (r) => (r.request().method() === "PATCH" ? r.fulfill({ json: { ok: true } }) : r.continue()));
  await page.route("**/api/pacientes/p07/contratos", (r) =>
    ++contratos === 1 ? r.fulfill({ status: 409, json: { erro: "Horário ocupado." } }) : r.fulfill({ status: 201, json: { id: "c1" } }),
  );
  await abrir(page, "/pacientes");
  await page.getByRole("button", { name: "Novo paciente" }).click();
  const d = page.getByRole("dialog");
  await d.getByLabel("Nome (ou pseudônimo)").fill("Dora Fictícia");
  await d.getByLabel("Terça").click();
  await d.getByLabel("Horário", { exact: true }).fill("10:00");
  await d.getByLabel("Valor por sessão").fill("200");
  await d.getByRole("button", { name: "Cadastrar" }).click();
  await expect(d.getByRole("alert")).toContainText("O paciente foi salvo, mas o horário fixo não.");
  await d.getByRole("button", { name: "Cadastrar" }).click();
  await expect(page).toHaveURL(/\/pacientes\/p07/);
  expect([criados, contratos]).toEqual([1, 2]);
});
