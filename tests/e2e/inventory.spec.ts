import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { Page, WebSocketRoute } from "@playwright/test";
import {
  invitationsPath, journalPath, journalResponseSchema, playerCommandResultSchema, playerCommandSchema,
  worldMessageSchema, worldStreamPath,
} from "@sbs/contracts";
import type { MapPoint, PlayerCommandResult, WorldSnapshot, WorldChange } from "@sbs/contracts";

const organizerHeaders = { Authorization: "Bearer mvp-01-e2e" };
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const count = (page: Page) => page.getByLabel("Комплектов с собой");

async function enter(page: Page, origin: string, code: string) {
  await page.goto(origin);
  await button(page, "Инженер").click();
  await page.getByLabel("Код приглашения").fill(code);
  await button(page, "Войти").click();
}

async function mapPixels(page: Page, size: WorldSnapshot["size"], point: MapPoint, offset: MapPoint, subject: "tree" | "van") {
  return page.locator(".map-stage canvas").evaluate((element, args) => {
    if (!(element instanceof HTMLCanvasElement)) throw new Error("На странице нет карты");
    const context = element.getContext("2d");
    if (!context) throw new Error("Карта не отрисована");
    const { width, height } = element;
    const total = args.size.width + args.size.depth;
    const zoom = Math.min(width / (total * 64 + 82), height / (total * 32 + 105), 1);
    const x = width / 2 + ((args.point.x - args.point.y) * 64 - (args.size.width - args.size.depth) * 32 + args.offset.x) * zoom;
    const y = height / 2 + ((args.point.x + args.point.y) * 32 - total * 16 + 28 + args.offset.y) * zoom;
    const radius = args.subject === "tree" ? 2 : 5;
    const pixels = context.getImageData(
      Math.round(x) - radius, Math.round(y) - radius, 2 * radius + 1, 2 * radius + 1,
    ).data;
    let matches = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      const [red, green, blue] = pixels.subarray(index, index + 3);
      const match = args.subject === "tree"
        ? Math.abs(red - 36) <= 2 && Math.abs(green - 110) <= 2 && Math.abs(blue - 101) <= 2
        : green - red > 18 && blue - red > 24 && red < 130;
      if (match) matches += 1;
    }
    return matches;
  }, { size, point, offset, subject });
}

test("collect and deliver survive lost acknowledgements with one mutation and one journal event", async ({
  page, browser, request, baseURL,
}) => {
  test.setTimeout(95_000);
  if (!baseURL) throw new Error("URL квартала не задан");
  const secondSession = await browser.newContext();
  const second = await secondSession.newPage();
  const observed: (WorldSnapshot | WorldChange)[] = [];
  const snapshots: WorldSnapshot[] = [];
  const results = new Map<string, PlayerCommandResult[]>();
  const attempts = new Map<string, string[]>();
  let link: { browserSide: WebSocketRoute; serverSide: WebSocketRoute } | undefined;

  await page.routeWebSocket("**" + worldStreamPath, (browserSide) => {
    const serverSide = browserSide.connectToServer();
    link = { browserSide, serverSide };
    browserSide.onMessage((frame) => {
      const command = playerCommandSchema.safeParse(JSON.parse(frame.toString()));
      if (command.success && (command.data.type === "inventory.collect" || command.data.type === "inventory.deliver")) {
        const ids = attempts.get(command.data.type) ?? [];
        ids.push(command.data.commandId);
        attempts.set(command.data.type, ids);
      }
      serverSide.send(frame);
    });
    serverSide.onMessage((frame) => {
      const raw = JSON.parse(frame.toString());
      const message = worldMessageSchema.safeParse(raw);
      if (message.success && message.data.type === "snapshot") snapshots.push(message.data);
      const ack = playerCommandResultSchema.safeParse(raw);
      if (ack.success && ack.data.inventoryFeedback) {
        const responses = results.get(ack.data.commandId) ?? [];
        responses.push(ack.data);
        results.set(ack.data.commandId, responses);
        if (responses.length === 1) {
          browserSide.close();
          serverSide.close();
          return;
        }
      }
      browserSide.send(frame);
    });
  });
  second.on("websocket", (socket) => {
    if (!socket.url().endsWith(worldStreamPath)) return;
    socket.on("framereceived", ({ payload }) => {
      const result = worldMessageSchema.safeParse(JSON.parse(payload.toString()));
      if (result.success) observed.push(result.data);
    });
  });

  async function rows(sessionId?: string) {
    const response = await request.get(journalPath, { headers: organizerHeaders, params: sessionId ? { sessionId } : {} });
    expect(response.status()).toBe(200);
    expect(response.headers()["cache-control"]).toBe("no-store");
    return journalResponseSchema.parse(await response.json()).events;
  }

  try {
    const codes = await Promise.all(["engineer-a", "engineer-b"].map(async (playerId) => {
      const response = await request.post(invitationsPath, { headers: organizerHeaders, data: { playerId } });
      expect(response.status()).toBe(201);
      return (await response.json()).code as string;
    }));
    await Promise.all([enter(page, baseURL, codes[0]), enter(second, baseURL, codes[1])]);
    await button(page, "Смартфон").click();
    await expect(count(page)).toHaveText("0");
    await button(second, "Склад").click();
    await expect(second.getByLabel("Количество комплектов")).toHaveText("3");
    const initial = observed.find((message) => message.type === "snapshot");
    const tree = initial?.entities.find((entity) => entity.id === "tree-01");
    if (!initial || !tree) throw new Error("На карте нет ёлки");
    const { size } = initial;
    await expect.poll(() => mapPixels(second, size, tree, { x: -15, y: -30 }, "tree"), {
      message: "Склад не заслоняет нижнюю ветку ёлки",
    }).toBeGreaterThan(10);

    function visibleVan(location: string) {
      return expect.poll(async () => {
        const view = [...observed].reverse().find((frame) => "engineers" in frame);
        const van = view?.engineers.find((engineer) => engineer.id === "engineer-a");
        return van?.travel.status === "arrived"
          ? await mapPixels(second, size, van, { x: 0, y: -20 }, "van") : 0;
      }, { message: `Виден фургон после прибытия. ${location}` }).toBeGreaterThan(20);
    }
    expect((await request.get(journalPath)).status()).toBe(401);
    expect((await page.request.get(journalPath)).status()).toBe(401);

    const premature = randomUUID();
    link!.serverSide.send(JSON.stringify({
      type: "inventory.collect", commandId: premature, locationId: "warehouse-01", itemId: "supply-kit",
    }));
    await expect(page.getByRole("alert")).toHaveText("Сначала прибудьте к месту выдачи или сдачи.");
    await expect(second.getByLabel("Количество комплектов")).toHaveText("3");

    await button(page, "Построить маршрут к складу").click();
    await button(page, "Подтвердить выезд").click();
    await button(page, "Открыть склад").click({ timeout: 36_000 });
    await visibleVan("Склад");
    await button(page, "Получить комплект").click();
    await expect(page.getByLabel("Результат операции")).toHaveText("Комплект получен", { timeout: 10_000 });
    await expect(count(page)).toHaveText("1");
    await expect(second.getByLabel("Количество комплектов")).toHaveText("2");
    const collected = attempts.get("inventory.collect")!;
    expect(collected).toEqual([collected[0], collected[0]]);
    const collectedReplies = results.get(collected[0])!;
    expect(collectedReplies).toEqual([collectedReplies[0], collectedReplies[0]]);
    expect(snapshots.at(-1)?.self).toMatchObject({
      cargo: { quantity: 1 }, travel: { status: "arrived", destinationId: "warehouse-01" },
    });

    await button(page, "Смартфон").click();
    await expect(count(page)).toHaveText("1");
    await button(page, "Комплект расходников").click();
    await expect(page.getByLabel("Выбранный предмет")).toHaveText("Комплект расходников");
    await button(page, "Построить маршрут к офису").click();
    await button(page, "Подтвердить выезд").click();
    await expect(page.getByLabel("Состояние поездки")).toHaveText("В пути");
    const officeTrip = (await rows()).filter(({ type }) => type === "travel.started").at(-1)?.tripId;
    expect(officeTrip).toBeTruthy();
    link!.browserSide.close();
    link!.serverSide.close();
    await expect.poll(() => snapshots.at(-1)?.self?.travel.tripId).toBe(officeTrip);
    expect(snapshots.at(-1)?.self?.cargo?.quantity).toBe(1);
    expect(snapshots.at(-1)?.self?.selectedItem?.id).toBe("supply-kit");

    await button(second, "Офис").click();
    await expect(second.getByLabel("Количество комплектов")).toHaveText("0");
    await button(page, "Открыть офис").click({ timeout: 13_000 });
    await visibleVan("Офис");
    await button(page, "Сдать комплект").click();
    await expect(page.getByLabel("Результат операции")).toHaveText("Комплект принят", { timeout: 10_000 });
    await expect(count(page)).toHaveText("0");
    await expect(second.getByLabel("Количество комплектов")).toHaveText("1");
    const delivered = attempts.get("inventory.deliver")!;
    expect(delivered).toEqual([delivered[0], delivered[0]]);
    const deliveredReplies = results.get(delivered[0])!;
    expect(deliveredReplies).toEqual([deliveredReplies[0], deliveredReplies[0]]);
    expect(snapshots.at(-1)?.self).toMatchObject({
      cargo: { quantity: 0 }, travel: { status: "arrived", destinationId: "office-01", tripId: officeTrip },
    });

    await button(page, "Сдать комплект").click();
    await expect(page.getByRole("alert")).toHaveText("У вас нет комплекта для сдачи.");
    await expect(second.getByLabel("Количество комплектов")).toHaveText("1");
    await page.reload();
    await button(page, "Смартфон").click();
    await expect(count(page)).toHaveText("0");
    await expect(button(page, "Открыть офис")).toBeEnabled();

    const events = await rows();
    const actorSession = events.find((event) => event.playerId === "engineer-a" && event.type === "session.signedIn")?.sessionId;
    expect(actorSession).toBeDefined();
    const sessionEvents = await rows(actorSession);
    expect(sessionEvents.length).toBeLessThan(events.length);
    expect(sessionEvents.every((item) => item.playerId === "engineer-a" && item.sessionId === actorSession)).toBe(true);
    expect(sessionEvents.map(({ type }) => type)).toEqual(expect.arrayContaining([
      "session.connected", "session.disconnected", "session.reconnected", "travel.started", "travel.arrived",
    ]));
    expect(sessionEvents.filter(({ commandId }) => commandId === premature)).toMatchObject([
      { type: "action.attempted" }, { type: "action.rejected", result: "supply_arrival_required" },
    ]);
    expect(sessionEvents.filter(({ commandId }) => commandId === collected[0])).toMatchObject([
      { type: "action.attempted" }, { type: "inventory.collected", revision: collectedReplies[0].revision },
    ]);
    expect(sessionEvents.filter(({ commandId }) => commandId === delivered[0])).toMatchObject([
      { type: "action.attempted" }, { type: "inventory.delivered", revision: deliveredReplies[0].revision },
    ]);
    expect(sessionEvents).toContainEqual(expect.objectContaining({ type: "action.rejected", result: "cargo_missing" }));
    expect(JSON.stringify(events)).not.toContain(codes[0]);
    expect(JSON.stringify(events)).not.toContain(codes[1]);
    expect(observed.length).toBeGreaterThan(0);
    expect(observed.every((frame) => !("self" in frame) || !frame.self ||
      (frame.self.playerId === "engineer-b" && frame.self.cargo?.quantity === 0))).toBe(true);
  } finally {
    await secondSession.close();
  }
});
