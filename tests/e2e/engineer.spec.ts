import { expect, test } from "@playwright/test";
import type { Page, WebSocketRoute } from "@playwright/test";
import {
  invitationsPath, playerCommandResultSchema, roadEventsPath, worldMessageSchema, worldStreamPath,
} from "@sbs/contracts";
import type { PlayerCommandResult, WorldChange, WorldSnapshot } from "@sbs/contracts";

const organizerHeaders = { Authorization: "Bearer mvp-01-e2e" };

async function enter(page: Page, url: string, code: string) {
  await page.goto(url);
  await page.getByRole("button", { name: "Инженер", exact: true }).click();
  await page.getByLabel("Код приглашения").fill(code);
  await page.getByRole("button", { name: "Войти", exact: true }).click();
}

const state = (page: Page) => page.getByLabel("Состояние поездки");
const phone = (page: Page) => page.getByRole("button", { name: "Смартфон", exact: true });

test("invited engineers share the map, with a private detour and the same trip after reconnecting", async ({
  page, browser, request, baseURL,
}) => {
  test.setTimeout(60_000);
  if (!baseURL) throw new Error("URL квартала не задан");
  const secondSession = await browser.newContext();
  const invalidSession = await browser.newContext();

  try {
    const second = await secondSession.newPage();
    const invalid = await invalidSession.newPage();
    const confirmIds: string[] = [];
    const confirmReplies: PlayerCommandResult[] = [];
    const ownerSnapshots: WorldSnapshot[] = [];
    const observerFrames: (WorldSnapshot | WorldChange)[] = [];
    let connection: { browserSide: WebSocketRoute; serverSide: WebSocketRoute } | undefined;

    await page.routeWebSocket("**" + worldStreamPath, (browserSide) => {
      const serverSide = browserSide.connectToServer();
      connection = { browserSide, serverSide };
      browserSide.onMessage((frame) => {
        const payload = JSON.parse(frame.toString());
        if (payload.type === "route.confirm") confirmIds.push(payload.commandId);
        serverSide.send(frame);
      });
      serverSide.onMessage((frame) => {
        const payload = JSON.parse(frame.toString());
        const ack = playerCommandResultSchema.safeParse(payload);
        if (ack.success && confirmIds.includes(ack.data.commandId)) {
          confirmReplies.push(ack.data);
          if (confirmReplies.length === 1) {
            browserSide.close();
            serverSide.close();
            return;
          }
        }
        const snapshot = worldMessageSchema.safeParse(payload);
        if (snapshot.success && snapshot.data.type === "snapshot") ownerSnapshots.push(snapshot.data);
        browserSide.send(frame);
      });
    });

    second.on("websocket", (socket) => {
      if (!socket.url().endsWith(worldStreamPath)) return;
      socket.on("framereceived", ({ payload }) => {
        const message = worldMessageSchema.safeParse(JSON.parse(payload.toString()));
        if (message.success) observerFrames.push(message.data);
      });
    });

    async function invite(playerId: string) {
      const response = await request.post(invitationsPath, {
        headers: organizerHeaders, data: { playerId },
      });
      expect(response.status()).toBe(201);
      return (await response.json()).code as string;
    }

    const [codeA, codeB] = await Promise.all([invite("engineer-a"), invite("engineer-b")]);
    await Promise.all([enter(page, baseURL, codeA), enter(second, baseURL, codeB), enter(invalid, baseURL, "expired")]);
    await expect(invalid.getByRole("alert")).toHaveText("Приглашение недействительно или истекло.");
    await expect(invalid.getByRole("region", { name: "Карта квартала" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Инженер Б", exact: true })).toBeVisible();
    await expect(second.getByRole("button", { name: "Инженер А", exact: true })).toBeVisible();

    await second.getByRole("button", { name: "Банк", exact: true }).click();
    await expect(second.getByRole("region", { name: "Смартфон инженера" })).toBeVisible();
    await expect(second.getByText("Доступных миссий пока нет.")).toBeVisible();
    await expect(second.getByText("Банкомат не обслуживает клиентов.")).toHaveCount(0);

    await phone(page).click();
    await page.getByRole("button", { name: "Банкомат перед открытием", exact: true }).click();
    await expect(page.getByText("Банкомат не обслуживает клиентов.")).toBeVisible();
    await expect(page.getByText("Диагностический мультиметр")).toBeVisible();
    await expect(page.getByRole("button", { name: "Открыть отделение" })).toBeDisabled();

    await page.getByRole("button", { name: "Построить маршрут к банку" }).click();
    await expect(state(page)).toHaveText("Готов к выезду");
    await expect(page.getByLabel("Время прибытия по предложению")).toBeVisible();
    await page.getByRole("button", { name: "Подтвердить выезд" }).click();

    await expect.poll(() => confirmReplies.length).toBe(2);
    expect(confirmIds).toHaveLength(2);
    expect(confirmIds[0]).toBe(confirmIds[1]);
    expect(confirmReplies[1]).toEqual(confirmReplies[0]);
    expect(confirmReplies[0].ok).toBe(true);
    await expect(state(page)).toHaveText("В пути");
    const resumed = ownerSnapshots.at(-1)?.self?.travel;
    expect(resumed?.tripId).toBeTruthy();
    expect(resumed?.route?.[0].edgeId).toBe("edge-open");
    expect(resumed?.arrivesAt).toBeTruthy();

    await page.getByRole("button", { name: "Карта", exact: true }).click();
    await expect(state(page)).toHaveText("В пути");
    await phone(page).click();
    await expect(state(page)).toHaveText("В пути");

    const event = await request.post(roadEventsPath, {
      headers: organizerHeaders,
      data: { type: "roadEvent.activate", eventId: "event-accident-01", commandId: "block-ssd002-next" },
    });
    expect(event.status()).toBe(200);
    await expect(page.getByText("Авария на подъезде к банку")).toBeVisible();
    await expect(page.getByLabel("Осталось до прибытия")).toHaveCount(0);
    await expect(page.getByLabel("Время прибытия по предложению")).toBeVisible();
    await page.getByRole("button", { name: "Подтвердить объезд" }).click();
    await expect(page.getByLabel("Осталось до прибытия")).toBeVisible();

    const watched = observerFrames.flatMap((message) => message.type === "engineersChanged"
      ? message.engineers.filter((engineer) => engineer.id === "engineer-a")
      : []);
    expect(watched.find(({ travel }) => travel.status === "moving")?.travel)
      .toEqual({ status: "moving", section: resumed?.route?.[0] });
    expect(observerFrames.every((message) => !("self" in message) || message.self?.playerId === "engineer-b")).toBe(true);

    await expect(state(page)).toHaveText("Прибыл", { timeout: 36_000 });
    expect(connection).toBeDefined();
    connection!.browserSide.close();
    connection!.serverSide.close();
    await expect.poll(() => ownerSnapshots.at(-1)?.self?.travel.status).toBe("arrived");
    expect(ownerSnapshots.at(-1)?.self?.travel.tripId).toBe(resumed?.tripId);
    await page.getByRole("button", { name: "Открыть отделение" }).click();
    await expect(page.getByRole("region", { name: "Отделение банка" })).toBeVisible();
    await expect(page.getByLabel("Статус банкомата")).toHaveText("Банкомат неисправен");
  } finally {
    await Promise.all([secondSession.close(), invalidSession.close()]);
  }
});
