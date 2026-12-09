import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { invitationsPath, worldMessageSchema, worldStreamPath } from "@sbs/contracts";
import type { WorldSnapshot } from "@sbs/contracts";
import { mapFrame, project } from "../../apps/web/src/features/map/map-geometry";

const organizerHeaders = { Authorization: "Bearer mvp-01-e2e" };
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

test("two browsers see the expanded city and only the repaired northern ATM switches to working", async ({
  page, browser, request, baseURL,
}) => {
  test.setTimeout(75_000);
  if (!baseURL) throw new Error("URL города не задан");
  const observerContext = await browser.newContext();
  try {
    const observer = await observerContext.newPage();
    let snapshot: WorldSnapshot | undefined;
    const artwork = new Set<string>();
    page.on("response", (response) => {
      const path = new URL(response.url()).pathname;
      const file = path.match(/\/(?:bank-crossing|actors)\/([^/]+\.webp)$/)?.[1];
      if (file && response.ok()) artwork.add(file);
    });
    page.on("websocket", (socket) => {
      if (!socket.url().endsWith(worldStreamPath)) return;
      socket.on("framereceived", ({ payload }) => {
        const message = worldMessageSchema.safeParse(JSON.parse(payload.toString()));
        if (message.success && message.data.type === "snapshot") snapshot = message.data;
      });
    });

    const profiles = [[page, "engineer-b"], [observer, "engineer-c"]] as const;
    await Promise.all(profiles.map(async ([tab, playerId]) => {
      const response = await request.post(invitationsPath, { headers: organizerHeaders, data: { playerId } });
      expect(response.status()).toBe(201);
      await tab.goto(baseURL);
      await button(tab, "Инженер").click();
      await tab.getByLabel("Код приглашения").fill((await response.json()).code);
      await button(tab, "Войти").click();
    }));

    for (const tab of [page, observer]) {
      await expect(tab.getByRole("heading", { name: "Зимний город" })).toBeVisible();
    }
    await expect.poll(() => snapshot?.entities.filter(({ kind }) => kind === "crossing").length).toBe(9);
    expect(snapshot?.locations?.filter(({ kind }) => kind === "bank")).toHaveLength(10);
    expect(snapshot?.mapArt).toBe("bank-crossing");
    const city = snapshot;
    if (!city?.waterfront) throw new Error("В снимке города отсутствует набережная");
    const { waterfront } = city;

    const pin = (tab: Page, branch: string, working = false) => tab.getByLabel(
      branch + (working ? ": Банкомат в работе" : ": Банкомат неисправен"), { exact: true },
    );
    const balloon = (tab: Page) => tab.locator(".map-atms").getByRole("status");
    for (const tab of [page, observer]) {
      await expect(tab.locator(".map-atm-pin")).toHaveCount(10);
      await expect(pin(tab, "Центральное отделение", true).locator(".map-atm-pin__shape"))
        .toHaveCSS("background-color", "rgb(22, 120, 76)");
      await expect(pin(tab, "Восточное отделение", true)).toBeVisible();
    }
    const northernPin = pin(page, "Северное отделение");
    await expect(northernPin.locator(".map-atm-pin__shape")).toHaveCSS("background-color", "rgb(189, 51, 72)");
    const cityRevision = await page.getByLabel("Ревизия").innerText();
    for (const [branch, report] of [
      ["Северное отделение", "Офлайн. Возможна проблема с питанием или связью."],
      ["Садовое отделение", "Офлайн. Возможна проблема с питанием или связью."],
      ["Речное отделение", "Закончились чеки"],
    ]) {
      await pin(page, branch).click();
      await expect(balloon(page)).toContainText(branch);
      await expect(balloon(page)).toContainText(report);
    }
    await expect(page.getByLabel("Ревизия")).toHaveText(cityRevision);
    const markersPath = test.info().outputPath("atm-markers.png");
    await page.locator(".map").screenshot({ path: markersPath });
    await test.info().attach("Геометки банкоматов", { path: markersPath, contentType: "image/png" });
    await page.keyboard.press("Escape");
    await expect(balloon(page)).toHaveCount(0);

    const canvas = page.locator(".map-stage canvas");
    await expect.poll(() => [...artwork].sort()).toEqual(["bank.webp", "ded-moroz.webp", "ground.webp", "spruce.webp", "van.webp"]);
    const fullMapPath = test.info().outputPath("winter-city.png");
    const fullMap = await canvas.screenshot({ path: fullMapPath });
    const pinAtFit = await northernPin.boundingBox();
    await button(page, "Приблизить").click();
    await expect.poll(() => northernPin.boundingBox()).not.toEqual(pinAtFit);
    let zoomed = fullMap;
    await expect.poll(async () => {
      zoomed = await canvas.screenshot();
      return zoomed.equals(fullMap);
    }).toBe(false);
    await button(page, "Показать весь квартал").click();
    await expect.poll(() => northernPin.boundingBox()).toEqual(pinAtFit);
    await expect.poll(async () => (await canvas.screenshot()).equals(zoomed)).toBe(false);
    await test.info().attach("Зимний город 3×3", { path: fullMapPath, contentType: "image/png" });

    const view = await canvas.boundingBox();
    if (!view) throw new Error("Карта недоступна");
    const frame = mapFrame(city);
    const fit = Math.min(view.width / frame.width, view.height / frame.height, 1);
    const dragStart = { x: view.x + view.width * 0.25, y: view.y + view.height * 0.25 };
    const focus = async (x: number, y: number) => {
      await page.mouse.move(dragStart.x, dragStart.y);
      await page.mouse.down();
      await page.mouse.move(
        dragStart.x + (frame.center.x - x) * fit,
        dragStart.y + (frame.center.y - y) * fit,
        { steps: 6 },
      );
      await page.mouse.up();
    };

    const river = project(19, city.size.depth + waterfront.promenadeDepth + waterfront.riverDepth * 0.62);
    await expect.poll(() => canvas.evaluate((surface: HTMLCanvasElement, { x, y }) => {
      const pixels = surface.getContext("2d")?.getImageData(Math.round(x) - 5, Math.round(y) - 5, 10, 10).data;
      return pixels && pixels.filter((value, index) =>
        index % 4 === 0 && value < 40 && pixels[index + 2] > 83 && pixels[index + 2] - pixels[index + 1] > 24,
      ).length;
    }, { x: view.width / 2 + (river.x - frame.center.x) * fit,
      y: view.height / 2 + (river.y + 26 - frame.center.y) * fit })).toBeGreaterThan(60);

    const promenade = project(8.7, city.size.depth + waterfront.promenadeDepth);
    await focus(promenade.x, promenade.y - 12);
    for (let step = 0; step < 5; step += 1) await button(page, "Приблизить").click();
    const waterfrontPath = test.info().outputPath("winter-waterfront.png");
    await canvas.screenshot({ path: waterfrontPath });
    await test.info().attach("Зимняя набережная вблизи", { path: waterfrontPath, contentType: "image/png" });
    await button(page, "Показать весь квартал").click();
    await expect.poll(() => northernPin.boundingBox()).toEqual(pinAtFit);

    await focus(110, 295);
    const zoomSteps = 8;
    for (let step = 0; step < zoomSteps; step += 1) await button(page, "Приблизить").click();
    const detailZoom = Math.min(1.6, fit * 1.2 ** zoomSteps);
    const bank = { x: view.width / 2 - 107 * detailZoom, y: view.height / 2 - 104 * detailZoom };
    await expect.poll(() => canvas.evaluate((surface: HTMLCanvasElement, { x, y }) => {
      const pixels = surface.getContext("2d")?.getImageData(Math.round(x) - 30, Math.round(y) - 25, 60, 50).data;
      if (!pixels) return 0;
      let warm = 0;
      for (let index = 0; index < pixels.length; index += 4) {
        const [red, green, blue] = pixels.subarray(index, index + 3);
        if (red > 150 && red - green > 25 && green - blue > 25) warm += 1;
      }
      return warm;
    }, bank)).toBeGreaterThan(30);
    await canvas.click({ position: bank });
    await expect(button(page, "Построить маршрут к банку")).toBeVisible();
    await expect(button(page, "Построить маршрут к офису")).toBeVisible();
    await expect(button(page, "Построить маршрут: Южный офис")).toBeVisible();
    await button(page, "Карта").click();

    const entitiesPath = "/api/v1/worlds/winter-pilot/entities";
    const created = await request.post(entitiesPath, { headers: organizerHeaders, data: {
      commandId: "city-art-create", type: "create", entityId: "city-art-van",
      catalogId: "service-van", spawnTargetId: "spawn-van",
    } });
    expect(created.ok()).toBe(true);
    const move = await request.post(entitiesPath + "/city-art-van/commands", { headers: organizerHeaders, data: {
      commandId: "city-art-drive", type: "moveTo", targetId: "bank-parking",
    } });
    expect(move.ok()).toBe(true);
    // At the parking location, the body of the textured van is in front of the bank.
    const van = { x: view.width / 2 - 81 * detailZoom, y: view.height / 2 - 34 * detailZoom };
    await expect.poll(() => canvas.evaluate((surface: HTMLCanvasElement, { x, y }) => {
      const pixels = surface.getContext("2d")?.getImageData(Math.round(x) - 6, Math.round(y) - 6, 12, 12).data;
      if (!pixels) return 0;
      let teal = 0;
      for (let index = 0; index < pixels.length; index += 4) {
        const [red, green, blue] = pixels.subarray(index, index + 3);
        if (green - red > 20 && blue - red > 25) teal += 1;
      }
      return teal;
    }, van), { timeout: 25_000 }).toBeGreaterThan(25);
    const detailPath = test.info().outputPath("bank-crossing.png");
    await canvas.screenshot({ path: detailPath });
    await test.info().attach("Перекрёсток у банка", { path: detailPath, contentType: "image/png" });
    await button(page, "Показать весь квартал").click();

    await button(page, "Северное отделение").click();
    await button(page, "Построить маршрут сюда").click();
    await button(page, "Подтвердить выезд").click();

    await button(observer, "Северное отделение").click();
    const status = (tab: Page) => tab.getByLabel("Статус выбранного банкомата");
    await expect(status(observer)).toHaveText("Банкомат неисправен");
    await pin(observer, "Северное отделение").click();
    await expect(balloon(observer)).toContainText("Офлайн");
    await button(page, "Открыть отделение").click({ timeout: 35_000 });
    await expect(page.getByRole("heading", { name: "Северное отделение" })).toBeVisible();
    await button(page, "Включить питание").click();
    await button(page, "Запустить контрольную проверку").click();
    await expect(status(observer)).toHaveText("Банкомат в работе");
    for (const tab of [page, observer]) {
      await expect(pin(tab, "Северное отделение", true).locator(".map-atm-pin__shape"))
        .toHaveCSS("background-color", "rgb(22, 120, 76)");
      await expect(pin(tab, "Станционное отделение")).toBeVisible();
    }
    await expect(balloon(observer)).toHaveCount(0);
    await button(observer, "Станционное отделение").click();
    await expect(status(observer)).toHaveText("Банкомат неисправен");
    await expect(button(observer, "АЗС")).toHaveCount(1);
    await expect(button(observer, "Автомойка")).toHaveCount(1);
  } finally {
    await observerContext.close();
  }
});
