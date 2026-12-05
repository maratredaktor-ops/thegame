import { expect, test } from "@playwright/test";
import type { Page, WebSocketRoute } from "@playwright/test";
import { quarterSchema, worldStreamPath } from "@sbs/contracts";
import fixture from "../../content/pilot/world/winter-pilot.json";

const organizerKey = "mvp-01-e2e";
const commandPath = "/api/v1/worlds/winter-pilot/entities/lamp-01/commands";
const lampStatus = (page: Page) => page.getByLabel("Состояние фонаря");
const revision = (page: Page) => page.getByLabel("Ревизия");

async function enterQuarter(page: Page, baseURL: string) {
  await page.goto(baseURL);
  await page.getByLabel("Ключ организатора").fill(organizerKey);
  await page.getByRole("button", { name: "Войти", exact: true }).click();
}

test("one organizer command lights the lamp in two independent tabs on the same revision", async ({
  page, browser, request, baseURL,
}) => {
  if (!baseURL) throw new Error("URL квартала не задан");
  const secondSession = await browser.newContext();
  try {
    const second = await secondSession.newPage();
    const pages = [page, second];
    await Promise.all(pages.map((tab) => enterQuarter(tab, baseURL)));
    const canvases = pages.map((tab) => tab.locator(".map-stage canvas"));

    for (const [index, tab] of pages.entries()) {
      await expect(tab.getByRole("heading", { name: "Зимний квартал" })).toBeVisible();
      await expect(tab.getByRole("button", { name: "Банк", exact: true })).toBeVisible();
      await expect(canvases[index]).toBeVisible();
      await expect(lampStatus(tab)).toHaveText("Выключен");
    }

    const initialRevision = Number(await revision(page).textContent());
    await expect(revision(second)).toHaveText(String(initialRevision));

    await page.getByRole("button", { name: "Приблизить", exact: true }).click();
    await page.getByRole("button", { name: "Банк", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Банк", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Фонарь", exact: true }).click();
    await expect(revision(page)).toHaveText(String(initialRevision));

    const pageOrigins = await Promise.all(pages.map((tab) => tab.evaluate(() => performance.timeOrigin)));
    const unlit = await Promise.all(canvases.map((canvas) => canvas.screenshot()));

    const reply = await request.post(commandPath, {
      headers: { Authorization: "Bearer " + organizerKey },
      data: { commandId: "mvp-01-e2e-lamp-on", type: "setState", lit: true },
    });
    expect(reply.ok()).toBe(true);
    expect(await reply.json()).toEqual({ commandId: "mvp-01-e2e-lamp-on", revision: initialRevision + 1 });

    for (const [index, tab] of pages.entries()) {
      await expect(lampStatus(tab)).toHaveText("Включён");
      await expect(revision(tab)).toHaveText(String(initialRevision + 1));
      expect(await tab.evaluate(() => performance.timeOrigin)).toBe(pageOrigins[index]);
      await expect.poll(async () => (await canvases[index].screenshot()).equals(unlit[index])).toBe(false);
    }
  } finally {
    await secondSession.close();
  }
});

test("a revision gap suspends deltas until a fresh snapshot arrives", async ({ page, baseURL }) => {
  if (!baseURL) throw new Error("URL квартала не задан");
  const content = quarterSchema.parse(fixture);
  const lamp = content.entities.find((entity) => entity.id === "lamp-01");
  if (lamp?.kind !== "lamp") throw new Error("В квартале отсутствует lamp-01");
  const lit = { ...lamp, lit: true };
  const snapshot = { ...content, type: "snapshot", revision: 10, serverTime: 0 };
  const change = { type: "entityChanged", worldId: content.worldId, entity: lit };
  const requests: string[] = [];
  let server!: WebSocketRoute;

  await page.routeWebSocket("**" + worldStreamPath, (route) => {
    server = route;
    route.onMessage((message) => requests.push(message.toString()));
    route.send(JSON.stringify(snapshot));
  });

  await enterQuarter(page, baseURL);
  await expect(lampStatus(page)).toHaveText("Выключен");
  await expect(revision(page)).toHaveText("10");

  server.send(JSON.stringify({ ...change, revision: 12 }));
  await expect.poll(() => requests).toEqual([JSON.stringify({ type: "requestSnapshot" })]);
  await expect(page.getByText("Обновление снимка")).toBeVisible();
  await expect(revision(page)).toHaveText("10");

  server.send(JSON.stringify({ ...change, revision: 11 }));
  await expect(lampStatus(page)).toHaveText("Выключен");
  await expect(revision(page)).toHaveText("10");

  server.send(JSON.stringify({
    ...snapshot,
    revision: 12,
    entities: content.entities.map((entity) => entity.id === lamp.id ? lit : entity),
  }));
  await expect(lampStatus(page)).toHaveText("Включён");
  await expect(revision(page)).toHaveText("12");
  await expect(page.getByText("Синхронизировано")).toBeVisible();

  server.send(JSON.stringify({ ...change, revision: 13, entity: lamp }));
  await expect(lampStatus(page)).toHaveText("Выключен");
  await expect(revision(page)).toHaveText("13");
});
