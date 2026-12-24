import fs from "node:fs";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { ARQUIVO_CONVITE } from "../playwright.login.config";

// Em ordem: cada teste continua de onde o anterior parou (o consultório vai ganhando pessoas).
test.describe.configure({ mode: "serial" });

const SENHA = "senha-de-teste-1";
const painel = (page: Page) => page.getByRole("heading", { name: /Bo(m|a) (dia|tarde|noite)/ });

async function criarAcesso(page: Page, link: string, nome: string, email: string) {
  await page.goto(link);
  await expect(page.getByText(email)).toBeVisible();
  await page.getByLabel("Seu nome").fill(nome);
  await page.getByLabel("Senha", { exact: true }).fill(SENHA);
  await page.getByLabel("Repita a senha").fill(SENHA);
  await page.getByRole("button", { name: "Criar acesso" }).click();
  await expect(painel(page)).toBeVisible();
}

async function entrar(page: Page, email: string, senha = SENHA) {
  await page.goto("/entrar");
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Senha").fill(senha);
  await page.getByRole("button", { name: "Entrar", exact: true }).click();
}

test("sem conta: pede o login e recusa senha errada", async ({ page }) => {
  const pedidos: string[] = [];
  page.on("request", (r) => r.url().includes("/api/") && pedidos.push(new URL(r.url()).pathname));
  await page.goto("/pacientes");
  await expect(page).toHaveURL(/\/entrar$/);
  await expect(page.getByText("Login simulado")).toHaveCount(0);
  // Antes do login, a tela não pede dado nenhum.
  expect([...new Set(pedidos)]).toEqual(["/api/acesso"]);
  await entrar(page, "ana@exemplo.com", "errada-errada");
  await expect(page.getByRole("alert")).toHaveText("E-mail ou senha incorretos.");
});

test("a dona entra pelo convite do terminal; o link não serve de novo", async ({ page }) => {
  const link = /https?:\/\/\S+/.exec(fs.readFileSync(ARQUIVO_CONVITE, "utf8"))![0];
  await criarAcesso(page, link, "Ana Teste", "ana@exemplo.com");
  await page.getByRole("button", { name: "Conta de Ana Teste" }).click();
  await expect(page.getByRole("menu")).toContainText("Dono");
  await page.getByRole("menuitem", { name: "Sair" }).click();
  await expect(page).toHaveURL(/\/entrar$/);
  await page.goto(link);
  await expect(page.getByText("Este convite não vale mais")).toBeVisible();
});

test("preferência acompanha a conta em outro navegador", async ({ page, browser }) => {
  await entrar(page, "ana@exemplo.com");
  await expect(painel(page)).toBeVisible();
  await page.goto("/configuracoes");
  const salvou = page.waitForResponse((r) => r.url().endsWith("/api/preferencias") && r.request().method() === "PATCH");
  await page.getByRole("radio", { name: "Escuro" }).click();
  expect((await salvou).status()).toBe(200);
  const outro = await (await browser.newContext()).newPage();
  await entrar(outro, "ana@exemplo.com");
  await expect(painel(outro)).toBeVisible();
  await expect(outro.locator("html")).toHaveClass(/dark/);
  await outro.context().close();
});

test("convidar, entrar como profissional e ser removida na hora", async ({ page, browser }) => {
  await entrar(page, "ana@exemplo.com");
  await expect(painel(page)).toBeVisible();
  await page.goto("/configuracoes");
  await page.getByLabel("E-mail", { exact: true }).fill("bia@exemplo.com");
  await page.getByRole("button", { name: "Convidar" }).click();
  const link = await page.getByLabel("Link do convite").inputValue();
  const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze();
  expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);

  const bia = await (await browser.newContext()).newPage();
  await criarAcesso(bia, link, "Bia Teste", "bia@exemplo.com");
  await bia.goto("/configuracoes");
  await expect(bia.getByText("Bia Teste", { exact: false }).first()).toBeVisible();
  await expect(bia.getByText("Só entra quem for convidado.")).toHaveCount(0);

  await page.reload();
  await page.getByRole("button", { name: "Remover Bia Teste" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remover" }).click();
  await expect(page.getByRole("button", { name: "Remover Bia Teste" })).toHaveCount(0);
  await bia.keyboard.press("Control+k");
  await bia.getByPlaceholder(/Buscar pacientes/).fill("teste");
  await expect(bia).toHaveURL(/\/entrar\?motivo=vencida/);
  await entrar(bia, "bia@exemplo.com");
  await expect(bia.getByRole("heading", { name: "Sem acesso a um consultório" })).toBeVisible();
  await bia.context().close();
});

test("suporte abre o app sem as notas", async ({ page, browser }) => {
  await entrar(page, "ana@exemplo.com");
  await expect(painel(page)).toBeVisible();
  await page.goto("/configuracoes");
  await page.getByLabel("E-mail", { exact: true }).fill("caio@exemplo.com");
  await page.getByLabel("Papel").click();
  await page.getByRole("option", { name: "Suporte" }).click();
  await page.getByRole("button", { name: "Convidar" }).click();
  const link = await page.getByLabel("Link do convite").inputValue();
  const caio = await (await browser.newContext()).newPage();
  const recusas: string[] = [];
  caio.on("response", (r) => r.status() >= 400 && recusas.push(`${r.status()} ${r.url()}`));
  await criarAcesso(caio, link, "Caio Teste", "caio@exemplo.com");
  await caio.waitForLoadState("networkidle");
  expect(recusas).toEqual([]);
  await caio.context().close();
});

test("sem uso por 30 minutos, bloqueia e pede o login", async ({ page }) => {
  await entrar(page, "ana@exemplo.com");
  await expect(painel(page)).toBeVisible();
  await page.evaluate(() => localStorage.setItem("consultorio:ultimo-uso", String(Date.now() - 31 * 60_000)));
  await page.mouse.click(5, 5);
  await expect(page).toHaveURL(/\/entrar\?motivo=inatividade/);
  await expect(page.getByText("ficou um tempo sem uso")).toBeVisible();
  await page.goto("/");
  await expect(page).toHaveURL(/\/entrar/);
});
