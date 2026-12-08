import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { equipmentActionSchema, equipmentPath, invitationsPath, worldStreamPath } from "@sbs/contracts";

const organizerHeaders = { Authorization: "Bearer mvp-01-e2e" };
const mapStatus = (page: Page, status: string) => page.getByLabel("Отделение банка: " + status, { exact: true });
const panelStatus = (page: Page) => page.getByLabel("Статус банкомата", { exact: true });
const outcome = (page: Page) => page.getByLabel("Результат действия");
const spares = (page: Page) => page.getByLabel("Остаток модулей");
const action = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const check = "Запустить контрольную проверку";
const replace = "Заменить модуль связи";

type AtmEffectsLog = { pins: string[]; panel: string[]; notes: number };
const atmEffects = (page: Page) => page.evaluate(() => (window as Window & { atmEffects?: AtmEffectsLog }).atmEffects);

async function enter(page: Page, url: string, code: string) {
  await page.goto(url);
  await action(page, "Инженер").click();
  await page.getByLabel("Код приглашения").fill(code);
  await action(page, "Войти").click();
  await expect(mapStatus(page, "Банкомат неисправен")).toBeVisible();
  await action(page, "Смартфон").click();
}

async function goToBank(page: Page) {
  await expect(action(page, "Открыть отделение")).toBeDisabled();
  await action(page, "Построить маршрут к банку").click();
  await action(page, "Подтвердить выезд").click();
  await action(page, "Открыть отделение").click({ timeout: 40_000 });
  await expect(page.getByRole("region", { name: "Панель банкомата" })).toBeVisible();
}

test("two engineers diagnose both ATM faults and see a single confirmed repair", async ({ page, browser, baseURL, request }) => {
  test.setTimeout(110_000);
  if (!baseURL) throw new Error("URL квартала не задан");
  const secondSession = await browser.newContext();
  try {
    const second = await secondSession.newPage();
    let race = false;
    const competingTests: { version: number; send: () => void }[] = [];
    const received: string[] = [];
    for (const player of [page, second]) {
      await player.addInitScript(() => {
        const log: AtmEffectsLog = { pins: [], panel: [], notes: 0 };
        Object.assign(window, { atmEffects: log });
        document.addEventListener("animationstart", (event) => {
          if (event.pseudoElement || !(event.target instanceof HTMLElement)) return;
          const status = event.target.dataset.atmEffect;
          if (status) (event.target.closest(".map-atm-pin") ? log.pins : log.panel).push(status);
        });
        const start = OscillatorNode.prototype.start;
        OscillatorNode.prototype.start = function (when) {
          log.notes += 1;
          start.call(this, when);
        };
      });
      await player.routeWebSocket("**" + worldStreamPath, (browserSide) => {
        const serverSide = browserSide.connectToServer();
        browserSide.onMessage((frame) => {
          const result = equipmentActionSchema.safeParse(JSON.parse(frame.toString()));
          if (race && result.success && result.data.action === "runSelfTest") {
            competingTests.push({ version: result.data.version, send: () => serverSide.send(frame) });
          } else {
            serverSide.send(frame);
          }
        });
        serverSide.onMessage((frame) => {
          received.push(frame.toString());
          browserSide.send(frame);
        });
      });
    }

    async function invite(playerId: string) {
      const response = await request.post(invitationsPath, {
        headers: organizerHeaders, data: { playerId },
      });
      expect(response.status()).toBe(201);
      return (await response.json()).code as string;
    }

    const [codeA, codeB] = await Promise.all([invite("engineer-a"), invite("engineer-b")]);
    await Promise.all([enter(page, baseURL, codeA), enter(second, baseURL, codeB)]);
    await action(page, "Банкомат перед открытием").click();
    await goToBank(page);

    const symptom = "Банкомат не обслуживает клиентов.";
    await expect(page.getByText(symptom)).toBeVisible();
    await expect(second.getByText(symptom)).toHaveCount(0);
    await action(page, "Проверить питание").click();
    await expect(outcome(page)).toHaveText("Питание отключено");
    await action(page, "Проверить антенну").click();
    await expect(outcome(page)).toHaveText("Проверка антенны недоступна без питания");
    await action(page, replace).click();
    await expect(page.getByRole("alert")).toHaveText("Замена модуля не устранит сбой питания.");
    await expect(spares(page)).toHaveText("1");
    await action(page, check).click();
    await expect(page.getByRole("alert")).toContainText("Контрольная проверка не пройдена");
    await action(page, "Включить питание").click();
    await expect(outcome(page)).toContainText("Питание включено");
    await expect(panelStatus(page)).toHaveText("Банкомат неисправен");
    await expect(mapStatus(second, "Банкомат неисправен")).toBeVisible();
    for (const player of [page, second]) {
      expect(await atmEffects(player)).toEqual({ pins: [], panel: [], notes: 0 });
    }
    await action(page, check).click();
    await expect(outcome(page)).toHaveText("Контрольная проверка пройдена.");
    await expect(panelStatus(page)).toHaveText("Банкомат в работе");
    await expect(mapStatus(second, "Банкомат в работе")).toBeVisible();
    await expect.poll(() => atmEffects(page)).toEqual({ pins: ["working"], panel: ["working"], notes: 6 });
    await expect.poll(() => atmEffects(second)).toEqual({ pins: ["working"], panel: [], notes: 6 });

    await goToBank(second);
    await expect(panelStatus(second)).toHaveText("Банкомат в работе");
    const reset = await request.post(equipmentPath, {
      headers: organizerHeaders,
      data: { type: "equipment.setFault", commandId: "e2e-link-fault", equipmentId: "atm-01", faultId: "fault-link-module" },
    });
    expect(reset.status()).toBe(200);
    for (const player of [page, second]) {
      await expect(panelStatus(player)).toHaveText("Банкомат неисправен");
      await expect(player.getByText(symptom)).toBeVisible();
    }
    await expect.poll(() => atmEffects(page)).toEqual({
      pins: ["working", "out_of_service"], panel: ["working", "out_of_service"], notes: 8,
    });
    await expect.poll(() => atmEffects(second)).toEqual({
      pins: ["working", "out_of_service"], panel: ["out_of_service"], notes: 8,
    });
    await action(second, "Проверить питание").click();
    await expect(outcome(second)).toHaveText("Питание в норме");
    await action(second, "Проверить антенну").click();
    await expect(outcome(second)).toHaveText("Модуль связи не отвечает");
    await expect(outcome(page)).toBeEmpty();
    await action(second, "Включить питание").click();
    await expect(second.getByRole("alert")).toHaveText("Питание уже включено.");
    await action(second, replace).click();
    await expect(second.getByRole("alert")).toHaveText("В комплекте нет запасного модуля связи.");
    await expect(spares(second)).toHaveText("0");
    await action(page, replace).click();
    await expect(outcome(page)).toContainText("Модуль заменён");
    await expect(spares(page)).toHaveText("0");
    await expect(mapStatus(second, "Банкомат неисправен")).toBeVisible();

    await expect(second.getByLabel("Ревизия")).toHaveText(await page.getByLabel("Ревизия").innerText());
    race = true;
    await Promise.all([action(page, check).click(), action(second, check).click()]);
    await expect.poll(() => competingTests.length).toBe(2);
    expect(competingTests[0].version).toBe(competingTests[1].version);
    for (const { send } of competingTests) send();
    for (const player of [page, second]) {
      await expect(panelStatus(player)).toHaveText("Банкомат в работе");
      await expect(mapStatus(player, "Банкомат в работе")).toBeVisible();
    }
    await expect.poll(async () => {
      const replies = await Promise.all([page, second].map(async (player) => [
        await outcome(player).textContent(),
        await player.getByRole("alert").allTextContents(),
      ]));
      return replies.flat(2).filter(Boolean).sort();
    }).toEqual([
      "Контрольная проверка пройдена.",
      "Состояние банкомата изменилось. Проверьте панель перед повтором.",
    ]);
    await expect(page.getByLabel("Ревизия")).toHaveText(await second.getByLabel("Ревизия").innerText());
    expect(received.every((frame) => !/fault-power-off|fault-link-module/.test(frame))).toBe(true);
    await expect.poll(() => atmEffects(page)).toEqual({
      pins: ["working", "out_of_service", "working"], panel: ["working", "out_of_service", "working"], notes: 14,
    });
    await expect.poll(() => atmEffects(second)).toEqual({
      pins: ["working", "out_of_service", "working"], panel: ["out_of_service", "working"], notes: 14,
    });
    await second.reload();
    await expect(mapStatus(second, "Банкомат в работе")).toBeVisible();
    await expect(second.locator("[data-atm-effect]")).toHaveCount(0);
    expect(await atmEffects(second)).toEqual({ pins: [], panel: [], notes: 0 });
  } finally {
    await secondSession.close();
  }
});
