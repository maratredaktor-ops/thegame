import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { signalPhaseAt, worldMessageSchema, worldStreamPath } from "@sbs/contracts";
import type { WorldChange, WorldSnapshot } from "@sbs/contracts";
import graph from "../../content/pilot/world/road-graph.json";
import pedestrianGraph from "../../content/pilot/world/pedestrian-graph.json";

const organizerKey = "mvp-01-e2e";
const createPath = "/api/v1/worlds/winter-pilot/entities";
const open = graph.edges.find((edge) => edge.id === "edge-van-open")!;
const closed = graph.edges.find((edge) => edge.id === "edge-van-blocked")!;
const passage = pedestrianGraph.edges.find((edge) => edge.id === "edge-fair-passage")!;
const approach = pedestrianGraph.edges.find((edge) => edge.id === "edge-crossing-approach")!;
const crossing = pedestrianGraph.edges.find((edge) => edge.id === "edge-cross-01")!;
const tree = pedestrianGraph.nodes.find((node) => node.id === "tree-01")!;
const revision = (page: Page) => page.getByLabel("Ревизия");
const vanStatus = (page: Page) => page.getByLabel("Состояние фургона");
const pedestrianStatus = (page: Page) => page.getByLabel("Состояние пешехода");
const vanButton = (page: Page) => page.getByRole("button", { name: "Служебный фургон" });
const pedestrianButton = (page: Page) => page.getByRole("button", { name: "Дед Мороз" });
const barrierButton = (page: Page) => page.getByRole("button", { name: "Дорожный барьер" });
const map = (page: Page) => page.locator(".map-stage canvas");

type Stream = (WorldSnapshot | WorldChange)[];
type SpriteDraw = { name: string; sourceX: number; sourceY: number };

function observeSprites(page: Page) {
  return page.addInitScript(() => {
    const draws: SpriteDraw[] = [];
    Object.defineProperty(globalThis, "spriteDraws", { value: draws });
    const draw = CanvasRenderingContext2D.prototype.drawImage;
    CanvasRenderingContext2D.prototype.drawImage = function (source, ...args: number[]) {
      if (source instanceof HTMLImageElement && args.length === 8) {
        const [sourceX, sourceY, width, height] = args;
        const name = width === 112 && height === 128 ? "ded-moroz"
          : width === 303 && (height === 234 || height === 264) ? "van" : undefined;
        if (name) {
          if (draws.length === 120) draws.shift();
          draws.push({ name, sourceX, sourceY });
        }
      }
      Reflect.apply(draw, this, [source, ...args]);
    };
  });
}

function spriteDraws(page: Page, name: string) {
  return page.evaluate((actor) => {
    const { spriteDraws } = globalThis as typeof globalThis & { spriteDraws: SpriteDraw[] };
    return spriteDraws.filter(({ name }) => name === actor);
  }, name);
}

function observe(page: Page) {
  const messages: Stream = [];
  page.on("websocket", (socket) => {
    if (!socket.url().endsWith(worldStreamPath)) return;
    socket.on("framereceived", ({ payload }) => {
      messages.push(worldMessageSchema.parse(JSON.parse(payload.toString())));
    });
  });
  return messages;
}

function traffic(stream: Stream, id: string) {
  return stream.flatMap((message) => message.type === "trafficChanged"
    ? message.entities.filter((entity) => entity.id === id).map((entity) => ({ revision: message.revision, entity }))
    : []);
}

async function enter(page: Page, baseURL: string) {
  await page.goto(baseURL);
  await page.getByLabel("Ключ организатора").fill(organizerKey);
  await page.getByRole("button", { name: "Войти", exact: true }).click();
}

function pedestrianPixels(page: Page, size: WorldSnapshot["size"]) {
  return map(page).evaluate((element, { size, path }) => {
    if (!(element instanceof HTMLCanvasElement)) throw new Error("На странице нет карты");
    const context = element.getContext("2d");
    if (!context) throw new Error("Карта не отрисована");
    const total = size.width + size.depth;
    const zoom = Math.min(element.width / (total * 64 + 82), element.height / (total * 32 + 105), 1);
    const points = path.map(({ x, y }) => ({
      x: element.width / 2 + ((x - y) * 64 - (size.width - size.depth) * 32) * zoom,
      y: element.height / 2 + ((x + y) * 32 - total * 16 + 28) * zoom,
    }));
    const left = Math.floor(Math.min(...points.map(({ x }) => x)) - 30 * zoom);
    const top = Math.floor(Math.min(...points.map(({ y }) => y)) - 58 * zoom);
    const width = Math.ceil(Math.max(...points.map(({ x }) => x)) + 30 * zoom) - left;
    const height = Math.ceil(Math.max(...points.map(({ y }) => y)) + 8 * zoom) - top;
    const pixels = context.getImageData(left, top, width, height).data;
    let count = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      const red = pixels[index];
      const green = pixels[index + 1];
      const blue = pixels[index + 2];
      if (red > 170 && green < 80 && blue < 95) count += 1;
    }
    return count;
  }, { size, path: passage.geometry });
}

test("SSD-006 joins the van, barrier, pedestrian crossing and lamp in one world", async ({ page, browser, request, baseURL }) => {
  const redWindow = pedestrianGraph.signals[0].phases.reduce((total, phase) => total + phase.durationSeconds * 1000, 0);
  test.setTimeout(redWindow + 60000);
  if (!baseURL) throw new Error("URL квартала не задан");
  const secondSession = await browser.newContext();
  const lateSession = await browser.newContext();
  const headers = { Authorization: "Bearer " + organizerKey };

  async function send(path: string, data: Record<string, unknown>) {
    const response = await request.post(createPath + path, { headers, data });
    expect(response.ok(), await response.text()).toBe(true);
    return response.json();
  }

  try {
    await send("/lamp-01/commands", { commandId: "ssd-006-initial-lamp", type: "setState", lit: false });
    const second = await secondSession.newPage();
    const late = await lateSession.newPage();
    const pages = [page, second, late];
    const streams = pages.map(observe);
    await observeSprites(page);
    await Promise.all([enter(page, baseURL), enter(second, baseURL)]);
    await expect(revision(page)).toBeVisible();
    const initial = Number(await revision(page).textContent());
    await expect(revision(second)).toHaveText(String(initial));
    for (const index of [0, 1]) {
      const frame = streams[index][0];
      expect(frame?.type).toBe("snapshot");
      if (frame?.type !== "snapshot") throw new Error("Первое сообщение должно быть снимком");
      expect(frame.entities.map((entity) => entity.id)).toEqual(expect.arrayContaining([
        "bank-01", "house-01", "house-02", "fair-01", "crossing-01",
        "ded-moroz-01", "signal-01", "tree-01", "lamp-01",
      ]));
      expect(frame.entities.find((entity) => entity.id === "lamp-01")).toMatchObject({ lit: false });
    }

    const initialSnapshot = streams[0][0];
    if (initialSnapshot.type !== "snapshot") throw new Error("Не получен начальный снимок");
    const signal = initialSnapshot.entities.find((entity) => entity.id === crossing.signalId);
    if (signal?.kind !== "signal") throw new Error("Не получен светофор перехода");

    const canvas = map(page);
    const beforeCamera = await canvas.screenshot();
    await page.getByRole("button", { name: "Приблизить", exact: true }).click();
    const bounds = await canvas.boundingBox();
    if (!bounds) throw new Error("Не видна карта квартала");
    await page.mouse.move(bounds.x + bounds.width * 0.35, bounds.y + bounds.height * 0.35);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width * 0.45, bounds.y + bounds.height * 0.42, { steps: 4 });
    await page.mouse.up();
    await expect.poll(async () => (await canvas.screenshot()).equals(beforeCamera)).toBe(false);
    await expect(revision(page)).toHaveText(String(initial));
    await expect(revision(second)).toHaveText(String(initial));
    await page.getByRole("button", { name: "Показать весь квартал", exact: true }).click();

    await send("", {
      commandId: "spawn-traffic-van", type: "create", entityId: "van-01",
      catalogId: "service-van", spawnTargetId: "spawn-van",
    });
    for (const tab of [page, second]) {
      await vanButton(tab).click();
      await expect(vanStatus(tab)).toHaveText("На стоянке");
    }
    await expect.poll(() => spriteDraws(page, "van").then((draws) => draws.length), {
      message: "Первый кадр фургона на стоянке отрисован из атласа",
    }).toBeGreaterThan(0);
    const fairPixels = () => pedestrianPixels(page, initialSnapshot.size);
    await expect.poll(fairPixels).toBeGreaterThan(0);

    const approachMs = (passage.durationSeconds + approach.durationSeconds) * 1000;
    await expect.poll(() => {
      const at = Date.now() + approachMs;
      const phase = signalPhaseAt(signal, at);
      return !phase.allowPedestrians && phase.endsAt - at > 4500;
    }, { timeout: redWindow + 3000, intervals: [100, 200] }).toBe(true);

    const move = await send("/van-01/commands", {
      commandId: "move-traffic-van", type: "moveTo", targetId: "bank-parking",
    });
    const pedestrianMove = await send("/ded-moroz-01/commands", {
      commandId: "move-traffic-pedestrian", type: "moveTo", targetId: "tree-01",
    });
    expect(move.revision).toBe(initial + 2);
    expect(pedestrianMove.revision).toBe(move.revision + 1);

    await expect.poll(fairPixels, {
      timeout: passage.durationSeconds * 1000,
      intervals: [50, 80],
      message: "Деда Мороза закрывает киоск",
    }).toBe(0);
    await expect.poll(fairPixels, {
      timeout: passage.durationSeconds * 1000,
      intervals: [80, 120],
      message: "Дед Мороз выходит с другой стороны киоска",
    }).toBeGreaterThan(0);
    await expect.poll(async () => new Set((await spriteDraws(page, "ded-moroz"))
      .filter(({ sourceY }) => sourceY === 0 || sourceY === 256).map(({ sourceX }) => sourceX)).size, {
      message: "При ходьбе используются разные позы",
    }).toBeGreaterThan(1);

    for (const tab of [page, second]) {
      await expect(vanStatus(tab)).toHaveText("В пути");
      await expect(tab.getByLabel("Цель фургона")).toContainText("bank-parking");
      await expect(tab.getByLabel("Текущий участок")).toHaveText(open.id);
    }

    await enter(late, baseURL);
    await vanButton(late).click();
    await expect(vanStatus(late)).toHaveText("В пути");
    await expect(late.getByLabel("Цель фургона")).toContainText("bank-parking");
    await expect(late.getByLabel("Текущий участок")).toHaveText(open.id);
    const lateSnapshot = streams[2][0];
    if (lateSnapshot.type !== "snapshot") throw new Error("Первое сообщение должно быть снимком");
    const lateVan = lateSnapshot.entities.find((entity) => entity.id === "van-01");
    if (lateVan?.kind !== "van" || lateVan.travel.status !== "moving") throw new Error("Фургон должен ехать");
    const vanSection = lateVan.travel.section;
    expect(lateSnapshot.serverTime).toBeGreaterThan(vanSection.startsAt);
    expect(lateSnapshot.serverTime).toBeLessThan(vanSection.endsAt);

    const barrier = {
      commandId: "place-traffic-barrier", type: "create", entityId: "barrier-01",
      catalogId: "road-barrier", spawnTargetId: closed.id, closesEdgeIds: [closed.id],
    };
    const closure = await send("", barrier);
    expect(await send("", barrier)).toEqual(closure);

    for (const [index, tab] of pages.entries()) {
      await barrierButton(tab).click();
      await expect(tab.getByLabel("Перекрытые участки")).toHaveText(closed.id);
      const event = streams[index].find((item) => item.revision === closure.revision);
      expect(event).toMatchObject({
        type: "trafficChanged",
        entities: [{ id: "barrier-01", kind: "barrier", closesEdgeIds: [closed.id] }],
        closedEdges: [{ id: closed.id, effect: "blocked" }],
      });
      await pedestrianButton(tab).click();
    }

    await expect(pedestrianStatus(page)).toHaveText("Ждёт зелёного сигнала", { timeout: approachMs + 3000 });
    await expect.poll(async () => {
      const last = (await spriteDraws(page, "ded-moroz")).slice(-14);
      return last.length === 14 && last.every(({ sourceX, sourceY }) =>
        sourceX === 0 && sourceY === last[0].sourceY);
    }, { message: "На красном отображается неподвижная поза" }).toBe(true);
    for (const [index, tab] of [page, second].entries()) {
      await expect(pedestrianStatus(tab)).toHaveText("Дошёл до цели", { timeout: redWindow + 8000 });
      const motion = traffic(streams[index], "ded-moroz-01");
      const held = motion.find(({ entity }) => entity.kind === "pedestrian" && entity.travel.status === "waiting");
      const crosses = motion.find(({ entity }) => entity.kind === "pedestrian" && entity.travel.status === "moving" &&
        entity.travel.section.edgeId === crossing.id);
      const stops = traffic(streams[index], "van-01").find(({ entity }) =>
        entity.kind === "van" && entity.travel.status === "waiting");
      expect(held?.entity).toMatchObject({
        ...crossing.geometry[0],
        travel: { status: "waiting", reason: "signal", targetId: "tree-01", signalId: signal.id },
      });
      expect(held!.revision).toBeLessThan(stops!.revision);
      if (held?.entity.kind !== "pedestrian" || held.entity.travel.status !== "waiting" ||
          crosses?.entity.kind !== "pedestrian" || crosses.entity.travel.status !== "moving") {
        throw new Error("Не получены ожидание и переход пешехода");
      }
      const section = crosses.entity.travel.section;
      expect(section.startsAt).toBe(held.entity.travel.resumeAt);
      const permitted = signalPhaseAt(signal, section.startsAt);
      expect(permitted.allowPedestrians).toBe(true);
      expect(section.endsAt).toBeLessThanOrEqual(permitted.endsAt);
      const arrival = motion.at(-1)?.entity;
      expect(arrival).toMatchObject({
        x: tree.x, y: tree.y,
        travel: { status: "arrived", targetId: "tree-01" },
        gesture: { kind: "wave" },
      });
    }

    const arrivalFrame = traffic(streams[0], "ded-moroz-01").at(-1)!;
    await expect.poll(async () => new Set((await spriteDraws(page, "ded-moroz"))
      .filter(({ sourceY }) => sourceY === 128 || sourceY === 384).map(({ sourceX }) => sourceX)).size, {
      message: "У ёлки Дед Мороз машет рукой", timeout: 2000,
    }).toBeGreaterThan(1);
    await expect(revision(page)).toHaveText(String(arrivalFrame.revision));

    for (const [index, tab] of pages.entries()) {
      await expect(pedestrianStatus(tab)).toHaveText("Дошёл до цели");
      await vanButton(tab).click();
      await expect(vanStatus(tab)).toHaveText("Дорога перекрыта");
      await expect(barrierButton(tab)).toHaveCount(1);
      const updates = traffic(streams[index], "van-01");
      expect(updates.at(-1)?.entity).toMatchObject({
        ...closed.geometry[0],
        travel: { status: "waiting", reason: "closure", targetId: "bank-parking" },
      });
      expect(updates.some(({ entity }) => entity.kind === "van" && entity.travel.status === "moving" &&
        entity.travel.section.edgeId === closed.id)).toBe(false);
    }

    const lamp = await send("/lamp-01/commands", { commandId: "ssd-006-lamp-on", type: "setState", lit: true });
    expect(lamp.revision).toBe(arrivalFrame.revision + 1);
    for (const tab of pages) {
      await tab.getByRole("button", { name: "Фонарь", exact: true }).click();
      await expect(tab.getByLabel("Состояние фонаря")).toHaveText("Включён");
      await expect(revision(tab)).toHaveText(String(lamp.revision));
    }
  } finally {
    await Promise.all([secondSession.close(), lateSession.close()]);
  }
});
