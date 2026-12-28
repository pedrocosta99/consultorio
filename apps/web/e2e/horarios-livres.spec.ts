import type { Page } from "@playwright/test";
import { abrir, expect, semViolacoesA11y, test } from "./fixtures";

/** Responde às gravações sem tocar no banco compartilhado e guarda o que foi enviado. */
async function gravar(page: Page, resposta: object) {
  const chamadas: Array<{ caminho: string; corpo: any }> = [];
  await page.route(/\/api\/(sessoes|compromissos|pacientes|contratos)/, (r) => {
    if (r.request().method() === "GET") return r.continue();
    chamadas.push({ caminho: new URL(r.request().url()).pathname, corpo: r.request().postDataJSON() });
    return r.fulfill({ json: { ok: true, ...resposta } });
  });
  return chamadas;
}

test("um paciente, várias datas e horas livres, com repetição e desfazer", { tag: "@fluxo" }, async ({ page }) => {
  const chamadas = await gravar(page, { ids: ["s_1", "s_2", "s_3", "s_4"] });
  await abrir(page, "/agenda?visao=dia&data=2026-11-07");
  await page.locator("main").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("c");
  const d = page.getByRole("dialog", { name: "Novo evento" });
  await d.getByLabel("Paciente").click();
  await page.getByRole("option", { name: "Lírio de Itu" }).click();
  await d.getByLabel("Data", { exact: true }).fill("2026-11-10");
  await d.getByLabel(/^Hora/).fill("15:00");
  await d.getByRole("button", { name: "Outra data e hora" }).click();
  await d.getByLabel("Outra data 1").fill("2026-11-13");
  await d.getByLabel("Outro horário 1").fill("09:30");
  await d.getByLabel("Repetição").click();
  await page.getByRole("option", { name: "A cada 2 semanas" }).click();
  await d.getByLabel("Até").fill("2026-11-27");
  await expect(d.getByRole("status").filter({ hasText: "4 sessões" })).toBeVisible();
  await expect(page).toHaveScreenshot("evento-varias-datas.png");
  await d.getByRole("button", { name: "Marcar 4 sessões" }).click();
  await expect(page.getByText("4 sessões marcadas na agenda.")).toBeVisible();
  expect(chamadas[0]).toMatchObject({
    caminho: "/api/sessoes/varias",
    corpo: { pacienteId: "p07", inicios: ["2026-11-10T18:00:00.000Z", "2026-11-13T12:30:00.000Z", "2026-11-24T18:00:00.000Z", "2026-11-27T12:30:00.000Z"] },
  });
  await page.getByRole("button", { name: "Desfazer" }).click();
  await expect.poll(() => chamadas[1]).toMatchObject({ caminho: "/api/sessoes/excluir", corpo: { ids: ["s_1", "s_2", "s_3", "s_4"] } });
});

test("compromisso pode ser vinculado a um paciente", { tag: "@fluxo" }, async ({ page }) => {
  const chamadas = await gravar(page, { id: "s_9" });
  await abrir(page, "/agenda?visao=dia&data=2026-11-04");
  await page.goto("/agenda?visao=lista&data=2026-11-04");
  await page.getByRole("button", { name: /Análise pessoal/ }).first().click();
  await page.getByRole("button", { name: "Vincular a um paciente" }).click();
  const d = page.getByRole("dialog", { name: "Vincular a um paciente" });
  await d.getByRole("button", { name: "Vincular" }).click();
  await expect(d.getByRole("alert")).toHaveText("Escolha o paciente.");
  await d.getByLabel("Paciente").click();
  await page.getByRole("option", { name: "Lírio de Itu" }).click();
  await expect(d.getByLabel("Valor", { exact: true })).toHaveValue("240,00");
  await semViolacoesA11y(page);
  await d.getByRole("button", { name: "Vincular" }).click();
  await expect(page.getByText("Agora é uma sessão do paciente.")).toBeVisible();
  expect(chamadas[0]!.caminho).toMatch(/^\/api\/compromissos\/[^/]+\/vincular$/);
  expect(chamadas[0]!.corpo).toMatchObject({ pacienteId: "p07", valor: { centavos: 24000, moeda: "BRL" } });
});

test("horário fixo com hora diferente em cada dia", async ({ page }) => {
  const chamadas = await gravar(page, { id: "p07" });
  await abrir(page, "/pacientes");
  await page.getByRole("button", { name: "Novo paciente" }).click();
  const d = page.getByRole("dialog");
  await d.getByLabel("Nome (ou pseudônimo)").fill("Dora Fictícia");
  await d.getByLabel("Terça").click();
  await d.getByLabel("Quinta").click();
  await d.getByLabel("Horário", { exact: true }).fill("10:00");
  await d.getByLabel("Horário diferente em cada dia").click();
  await d.locator('[data-campo="horario4"] input').fill("15:00");
  await d.getByLabel("Valor por sessão").fill("200");
  await semViolacoesA11y(page);
  await d.getByRole("button", { name: "Cadastrar" }).click();
  await expect.poll(() => chamadas.length).toBe(2);
  expect(chamadas[1]!.corpo).toMatchObject({ diasSemana: [2, 4], horario: "10:00", horariosDia: { "4": "15:00" } });
});
