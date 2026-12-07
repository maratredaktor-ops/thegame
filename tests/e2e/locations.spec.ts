import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { Page, WebSocketRoute } from "@playwright/test";
import { invitationsPath, roadEventsPath, worldMessageSchema, worldStreamPath } from "@sbs/contracts";
import type { WorldChange, WorldSnapshot } from "@sbs/contracts";

const organizerHeaders = { Authorization: "Bearer mvp-01-e2e" };
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

function recordWorld(page: Page) {
  let world: WorldSnapshot | Extract<WorldChange, { type: "engineersChanged" }> | undefined;
  page.on("websocket", (socket) => {
    if (!socket.url().endsWith(worldStreamPath)) return;
    socket.on("framereceived", ({ payload }) => {
      const parsed = worldMessageSchema.safeParse(JSON.parse(payload.toString()));
      if (parsed.success && (parsed.data.type === "snapshot" || parsed.data.type === "engineersChanged")) world = parsed.data;
    });
  });
  return () => world;
}

test("three engineers share locations while vehicle service, delays and the second ATM follow the active trip", async ({
  page, browser, request, baseURL,
}) => {
  test.setTimeout(110_000);
  const observerContext = await browser.newContext();
  const thirdContext = await browser.newContext();
  try {
    const observer = await observerContext.newPage();
    const third = await thirdContext.newPage();
    const observerWorld = recordWorld(observer);
    const thirdWorld = recordWorld(third);
    let link: WebSocketRoute | undefined;
    let ownerWorld: WorldSnapshot | Extract<WorldChange, { type: "engineersChanged" }> | undefined;
    await page.routeWebSocket("**" + worldStreamPath, (socket) => {
      link = socket.connectToServer();
      link.onMessage((frame) => {
        const parsed = worldMessageSchema.safeParse(JSON.parse(frame.toString()));
        if (parsed.success && (parsed.data.type === "snapshot" || parsed.data.type === "engineersChanged")) ownerWorld = parsed.data;
        socket.send(frame);
      });
    });

    const players = [[page, "engineer-a"], [observer, "engineer-b"], [third, "engineer-c"]] as const;
    await Promise.all(players.map(async ([player, id]) => {
      const response = await request.post(invitationsPath, { headers: organizerHeaders, data: { playerId: id } });
      expect(response.status()).toBe(201);
      await player.goto(baseURL!);
      await button(player, "Инженер").click();
      await player.getByLabel("Код приглашения").fill((await response.json()).code);
      await button(player, "Войти").click();
    }));
    await expect.poll(() => observerWorld()?.engineers.length).toBe(3);
    const markers = observerWorld()!.engineers;
    expect(new Set(markers.map(({ x, y }) => x + "," + y)).size).toBe(3);
    await expect.poll(() => thirdWorld()?.self?.playerId).toBe("engineer-c");
    expect(observerWorld()?.self?.playerId).toBe("engineer-b");

    await button(page, "Смартфон").click();
    await button(page, "Банкомат перед открытием").click();
    await button(page, "Диагностический мультиметр").click();
    await expect(page.getByLabel("Выбранный предмет")).toHaveText("Диагностический мультиметр");
    await expect(page.getByLabel("Топливо")).toHaveText("35%");
    await expect(page.getByLabel("Чистота фургона")).toHaveText("Грязный");
    await expect(button(page, "Открыть парковку")).toHaveCount(0);

    link!.send(JSON.stringify({ type: "location.action", locationId: "fuel-01", action: "refuel", commandId: randomUUID() }));
    await expect(page.getByRole("alert")).toHaveText("Сначала прибудьте к месту действия.");
    await expect(page.getByLabel("Топливо")).toHaveText("35%");

    const go = async (label: string) => {
      await button(page, label).click();
      await button(page, "Подтвердить выезд").click();
    };
    const arrival = (label: string, timeout = 28_000) => button(page, label).click({ timeout });

    await button(observer, "Шлагбаум парковки").click();
    await expect(observer.getByLabel("Состояние шлагбаума")).toHaveText("Шлагбаум закрыт");
    await go("Построить маршрут к парковке");
    await expect(button(page, "Открыть парковку")).toHaveCount(0);
    await arrival("Открыть парковку");
    await button(page, "Смартфон").click();
    await button(page, "Построить маршрут к АЗС").click();
    await expect(page.getByRole("alert")).toHaveText("Поднимите шлагбаум, чтобы выехать с парковки.");
    await button(page, "Открыть парковку").click();
    await button(page, "Поднять шлагбаум").click();
    await expect(page.getByLabel("Состояние шлагбаума")).toHaveText("Шлагбаум открыт");
    await expect(observer.getByLabel("Состояние шлагбаума")).toHaveText("Шлагбаум открыт");

    await button(page, "Смартфон").click();
    await go("Построить маршрут к АЗС");
    await expect.poll(() => ownerWorld?.self?.travel.route?.[0].edgeId).toBe("edge-parking-fuel");
    const original = ownerWorld!.self!.travel;
    const event = await request.post(roadEventsPath, {
      headers: organizerHeaders, data: { type: "roadEvent.activate", eventId: "event-delivery-delay-01", commandId: "locations-delay" },
    });
    expect(event.status()).toBe(200);
    await expect(page.getByLabel("Причина замедления")).toHaveText("Разгрузка на выезде с парковки");
    await expect(observer.getByText("Проезд замедлен", { exact: true })).toBeVisible();
    expect(ownerWorld?.self?.travel).toMatchObject({ status: "moving", tripId: original.tripId });
    expect(ownerWorld?.self?.travel.arrivesAt).toBeGreaterThan(original.arrivesAt!);
    expect(ownerWorld?.self?.travel.route?.map(({ edgeId }) => edgeId)).toEqual(["edge-parking-fuel"]);
    await expect(button(page, "Подтвердить объезд")).toHaveCount(0);

    await arrival("Открыть АЗС", 15_000);
    await button(page, "Заправить фургон").click();
    await expect(page.getByLabel("Топливо")).toHaveText("100%");
    await button(page, "Смартфон").click();
    await go("Построить маршрут к автомойке");
    await arrival("Открыть автомойку", 12_000);
    await button(page, "Вымыть фургон").click();
    await expect(page.getByLabel("Чистота фургона")).toHaveText("Чистый");
    await button(observer, "Смартфон").click();
    await expect(observer.getByLabel("Топливо")).toHaveText("35%");
    await expect(observer.getByLabel("Чистота фургона")).toHaveText("Грязный");

    await button(page, "Смартфон").click();
    await expect(page.getByLabel("Топливо")).toHaveText("100%");
    await expect(page.getByLabel("Чистота фургона")).toHaveText("Чистый");
    await go("Построить маршрут: Западное отделение банка");
    await arrival("Открыть отделение", 30_000);
    await button(page, "Проверить питание").click();
    await expect(page.getByLabel("Результат действия")).toHaveText("Питание в норме");
    await button(page, "Проверить антенну").click();
    await expect(page.getByLabel("Результат действия")).toHaveText("Модуль связи не отвечает");
    await button(page, "Заменить модуль связи").click();
    await expect(page.getByLabel("Остаток модулей")).toHaveText("0");
    await button(page, "Запустить контрольную проверку").click();
    await expect(page.getByLabel("Статус банкомата")).toHaveText("Банкомат в работе");
    await button(observer, "Карта").click();
    await button(observer, "Западное отделение банка").click();
    await expect(observer.getByLabel("Статус выбранного банкомата")).toHaveText("Банкомат в работе");
    await expect(observer.getByLabel("Отделение банка: Банкомат неисправен", { exact: true })).toBeVisible();
  } finally {
    await thirdContext.close();
    await observerContext.close();
  }
});
