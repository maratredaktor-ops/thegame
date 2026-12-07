import { expect, firefox, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import {
  invitationsPath, journalPath, journalResponseSchema, reportsPath, roadEventsPath, voiceGrantPath, voiceGrantSchema, worldMessageSchema, worldStreamPath,
} from "@sbs/contracts";

const organizerHeaders = { Authorization: "Bearer mvp-01-e2e" };
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const callState = (page: Page) => page.getByLabel("Состояние звонка");
const zone = (page: Page) => page.getByLabel("Зона связи");
const ptt = "Удерживайте, чтобы говорить";

async function enter(page: Page, origin: string, code: string) {
  await page.goto(origin);
  await button(page, "Инженер").click();
  await page.getByLabel("Код приглашения").fill(code);
  await button(page, "Войти").click();
  await button(page, "Связь").click();
  await expect(page.getByLabel("Коллега")).toBeVisible();
}

async function chat(page: Page, text: string) {
  await page.getByLabel("Сообщение", { exact: true }).fill(text);
  await button(page, "Отправить сообщение").click();
}

async function joinLocal(page: Page) {
  await button(page, "Включить локальный голос").click();
  await expect(button(page, ptt)).toBeEnabled({ timeout: 15_000 });
}

async function signalLevel(page: Page, peerId: string): Promise<number> {
  return page.evaluate(async (id) => {
    const element = Array.from(document.querySelectorAll("audio[data-voice-peer]"))
      .find((item): item is HTMLAudioElement => item instanceof HTMLAudioElement && item.dataset.voicePeer === id);
    if (!(element?.srcObject instanceof MediaStream)) return 0;
    const context = new AudioContext();
    try {
      await context.resume();
      const source = context.createMediaStreamSource(element.srcObject);
      const analyzer = context.createAnalyser();
      source.connect(analyzer);
      await new Promise((resolve) => setTimeout(resolve, 220));
      const samples = new Float32Array(analyzer.fftSize);
      analyzer.getFloatTimeDomainData(samples);
      return Math.sqrt(samples.reduce((sum, item) => sum + item * item, 0) / samples.length);
    } finally {
      await context.close();
    }
  }, peerId);
}

async function travel(page: Page) {
  await button(page, "Смартфон").click();
  await button(page, "Построить маршрут к банку").click();
  await button(page, "Подтвердить выезд").click();
}

test("SSD-005 carries live audio and text during the detour and isolates the local channel", async ({ page, browser, request, baseURL }) => {
  test.setTimeout(155_000);
  if (!baseURL) throw new Error("URL квартала не задан");
  const secondSession = await browser.newContext();
  const thirdSession = await browser.newContext();
  const second = await secondSession.newPage();
  const third = await thirdSession.newPage();

  try {
    const arrivals: number[] = [];
    const grants: { room: string; url: string; token: string }[] = [];
    let sdkModule: string | undefined;
    second.on("request", (outgoing) => {
      if (/livekit-client.*\.js(?:\?|$)/.test(outgoing.url())) sdkModule = outgoing.url();
    });
    second.on("response", async (response) => {
      if (new URL(response.url()).pathname !== voiceGrantPath || response.status() !== 200) return;
      grants.push({ room: response.request().postDataJSON().room, ...voiceGrantSchema.parse(await response.json()) });
    });
    page.on("websocket", (socket) => {
      if (!socket.url().endsWith(worldStreamPath)) return;
      socket.on("framereceived", ({ payload }) => {
        const parsed = worldMessageSchema.safeParse(JSON.parse(payload.toString()));
        if (parsed.success && (parsed.data.type === "engineersChanged" || parsed.data.type === "snapshot")) {
          const arrivesAt = parsed.data.self?.travel.arrivesAt;
          if (arrivesAt) arrivals.push(arrivesAt);
        }
      });
    });

    const ids = ["engineer-a", "engineer-b", "engineer-c"];
    const codes = await Promise.all(ids.map(async (playerId) => {
      const invited = await request.post(invitationsPath, { headers: organizerHeaders, data: { playerId } });
      expect(invited.status()).toBe(201);
      return (await invited.json()).code as string;
    }));
    await Promise.all([page, second, third].map((player, index) => enter(player, baseURL, codes[index])));
    await expect(zone(page)).toHaveText("Восточный въезд");
    await expect(zone(second)).toHaveText("Северный въезд");
    await expect(page.getByRole("button", { name: "Инженер Б", exact: true })).toBeVisible();
    const beforeCamera = await page.getByLabel("Ревизия").innerText();
    await button(page, "Приблизить").click();
    const canvas = page.locator("canvas");
    const bounds = await canvas.boundingBox();
    if (!bounds) throw new Error("Карта квартала недоступна");
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width / 2 + 60, bounds.y + bounds.height / 2 + 20);
    await page.mouse.up();
    await expect(page.getByLabel("Ревизия")).toHaveText(beforeCamera);

    await third.evaluate(() => {
      navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("User denied microphone", "NotAllowedError"); };
    });
    await Promise.all([joinLocal(second), joinLocal(third)]);
    await expect.poll(() => grants.length > 0 && !!sdkModule).toBe(true);
    const oldLocal = grants[0];
    await button(third, ptt).focus();
    await third.keyboard.down("Space");
    await expect(third.getByText("Микрофон недоступен. Проверьте разрешение браузера.")).toBeVisible();
    await third.keyboard.up("Space");
    await button(third, "Локальный чат").click();
    await button(second, "Локальный чат").click();
    await chat(third, "Северный въезд открыт");
    await expect(second.getByRole("log")).toContainText("Северный въезд открыт");
    await expect(page.getByRole("log")).not.toContainText("Северный въезд открыт");

    await button(second, ptt).focus();
    await second.keyboard.down("Space");
    await expect.poll(() => signalLevel(third, "engineer-b"), { timeout: 10_000 }).toBeGreaterThan(0.01);
    await expect.poll(() => signalLevel(page, "engineer-b")).toBe(0);
    await second.keyboard.up("Space");
    await expect.poll(() => signalLevel(third, "engineer-b")).toBeLessThan(0.005);

    await page.getByLabel("Коллега").selectOption("engineer-b");
    await second.getByLabel("Коллега").selectOption("engineer-a");
    await button(second, "Личный чат").click();
    await button(page, "Позвонить").click();
    await button(second, "Отклонить").click();
    await expect(callState(page)).toHaveText("Звонок отклонён");
    await expect(callState(second)).toHaveText("Звонок отклонён");

    await button(page, "Смартфон").click();
    await button(page, "Банкомат перед открытием").click();
    await button(page, "Построить маршрут к банку").click();
    await button(page, "Подтвердить выезд").click();
    await expect(page.getByLabel("Состояние поездки")).toHaveText("В пути");
    await button(page, "Карта").click();
    await expect(page.getByLabel("Состояние поездки")).toHaveText("В пути");
    await button(page, "Смартфон").click();
    const road = await request.post(roadEventsPath, {
      headers: organizerHeaders,
      data: { type: "roadEvent.activate", eventId: "event-accident-01", commandId: "voice-slice-detour" },
    });
    expect(road.status()).toBe(200);
    await button(page, "Подтвердить объезд").click();
    await expect.poll(() => new Set(arrivals).size).toBe(2);
    const detourArrival = arrivals.at(-1);
    expect(detourArrival).toBeDefined();

    await chat(page, "Еду по объезду");
    await expect(second.getByRole("log")).toContainText("Еду по объезду");
    await expect(third.getByRole("log")).not.toContainText("Еду по объезду");
    await button(page, "Позвонить").click();
    await expect(callState(second)).toHaveText("Входящий звонок");
    await button(second, "Принять").click();
    await Promise.all([page, second].map((player) => expect(callState(player)).toHaveText("На связи", { timeout: 18_000 })));
    await expect.poll(() => signalLevel(page, "engineer-b"), { timeout: 8000 }).toBeGreaterThan(0.01);
    await expect.poll(() => signalLevel(second, "engineer-a"), { timeout: 8000 }).toBeGreaterThan(0.01);
    await expect(page.getByLabel("Состояние поездки")).toHaveText("В пути");
    expect(arrivals.at(-1)).toBe(detourArrival);
    await expect(third.locator("audio[data-voice-peer]")).toHaveCount(0);
    await expect.poll(() => grants.length).toBeGreaterThan(1);
    const direct = grants.at(-1)!;
    expect(direct.room).not.toBe(oldLocal.room);
    expect((await third.request.post(voiceGrantPath, { data: { room: direct.room } })).status()).toBe(403);
    expect((await second.request.post(voiceGrantPath, { data: { room: oldLocal.room } })).status()).toBe(403);
    const canJoin = (grant: { url: string; token: string }) => {
      const body = JSON.parse(Buffer.from(grant.token.split(".")[1], "base64url").toString("utf8"));
      expect(body.exp * 1000).toBeGreaterThan(Date.now());
      return second.evaluate(async (options) => {
        const { Room } = await import(options.sdkModule);
        const room = new Room();
        try {
          await room.connect(options.url, options.token, { maxRetries: 0, websocketTimeout: 2500, peerConnectionTimeout: 2500 });
          return true;
        } catch {
          return false;
        } finally {
          await room.disconnect();
        }
      }, { sdkModule: sdkModule!, ...grant });
    };
    expect(await canJoin(oldLocal)).toBe(false);

    await button(second, "Отключить звук").click();
    await expect(second.locator('audio[data-voice-peer="engineer-a"]')).toHaveJSProperty("muted", true);
    await button(second, "Пожаловаться").click();
    await second.getByLabel("Причина жалобы").selectOption("disruption");
    await button(second, "Отправить жалобу").click();
    await expect(second.getByText("Жалоба отправлена.")).toBeVisible();
    expect((await request.get(reportsPath)).status()).toBe(401);
    const reports = await request.get(reportsPath, { headers: organizerHeaders });
    expect((await reports.json()).reports).toMatchObject([{ reporterId: "engineer-b", peerId: "engineer-a", reason: "disruption" }]);

    await button(page, "Открыть отделение").click({ timeout: 38_000 });
    await expect(zone(page)).toHaveText("Отделение банка");
    await expect(callState(page)).toHaveText("На связи");
    await button(page, "Проверить питание").click();
    await expect(page.getByLabel("Результат действия")).toHaveText("Питание отключено");
    await button(page, "Проверить антенну").click();
    await expect(page.getByLabel("Результат действия")).toHaveText("Проверка антенны недоступна без питания");
    await button(page, "Заменить модуль связи").click();
    await expect(page.getByRole("alert")).toHaveText("Замена модуля не устранит сбой питания.");
    await button(page, "Включить питание").click();
    await button(page, "Запустить контрольную проверку").click();
    await expect(second.getByLabel("Отделение банка: Банкомат в работе", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Отделение банка: Банкомат в работе", { exact: true })).toBeVisible();
    await button(page, "Завершить звонок").click();
    await expect(callState(second)).toHaveText("Звонок завершён");
    const journalResponse = await request.get(journalPath, { headers: organizerHeaders });
    expect(journalResponse.status()).toBe(200);
    const journal = journalResponseSchema.parse(await journalResponse.json()).events;
    expect(journal).toEqual(expect.arrayContaining([
      expect.objectContaining({ playerId: "engineer-a", type: "travel.rerouted" }),
      expect.objectContaining({ playerId: "engineer-a", type: "travel.arrived", objectId: "branch-01" }),
      expect.objectContaining({ playerId: "engineer-a", type: "equipment.restored", objectId: "atm-01" }),
      expect.objectContaining({ playerId: "engineer-a", type: "call.connected", objectId: direct.room }),
      expect.objectContaining({ playerId: "engineer-b", type: "call.finished", objectId: direct.room, result: "ended" }),
    ]));
    expect(JSON.stringify(journal)).not.toContain("Еду по объезду");
    expect(JSON.stringify(journal)).not.toContain(direct.token);
    expect((await second.request.post(voiceGrantPath, { data: { room: direct.room } })).status()).toBe(403);
    expect(await canJoin(direct)).toBe(false);

    await second.reload();
    await button(second, "Связь").click();
    await second.getByLabel("Коллега").selectOption("engineer-a");
    await expect(button(second, "Вернуть звук")).toBeVisible();
    await expect(second.getByRole("log")).toContainText("Еду по объезду");

    await Promise.all([travel(second), travel(third)]);
    await expect(button(third, "Открыть отделение")).toBeEnabled({ timeout: 35_000 });
    await expect(button(second, "Открыть отделение")).toBeEnabled({ timeout: 35_000 });
    await button(third, "Открыть отделение").click();
    await expect(zone(third)).toHaveText("Отделение банка");
    await expect(zone(second)).toHaveText("Улица у банка");
    await button(third, "Локальный чат").click();
    await button(second, "Локальный чат").click();
    await chat(third, "Внутри отделения");
    await expect(third.getByRole("log")).toContainText("Внутри отделения");
    await expect(second.getByRole("log")).not.toContainText("Внутри отделения");
    await button(page, "Вернуться на карту").click();
    await expect(zone(page)).toHaveText("Улица у банка");
    await Promise.all([joinLocal(second), joinLocal(page)]);
    await button(second, ptt).focus();
    await second.keyboard.down("Space");
    await expect.poll(() => signalLevel(page, "engineer-b"), { timeout: 8000 }).toBeGreaterThan(0.01);
    await expect.poll(() => signalLevel(third, "engineer-b")).toBe(0);
    await second.keyboard.up("Space");
  } finally {
    await secondSession.close();
    await thirdSession.close();
  }
});

test("Chrome and Firefox exchange audio through the local media server", async ({ page, request, baseURL, browserName }) => {
  test.skip(browserName !== "chromium", "Runs with Chromium and launches Firefox as its peer");
  test.skip(process.env.VOICE_TEST_FIREFOX !== "1", "Requires the optional Playwright Firefox installation");
  test.setTimeout(60_000);
  if (!baseURL) throw new Error("URL квартала не задан");
  const browser = await test.step("Launch Firefox", () => firefox.launch({
    executablePath: firefox.executablePath(),
    args: [],
    firefoxUserPrefs: {
      "media.navigator.streams.fake": true,
      "media.navigator.permission.disabled": true,
      "media.autoplay.default": 0,
    },
  }));
  try {
    const second = await browser.newPage();
    const ids = ["engineer-a", "engineer-c"];
    const codes = await Promise.all(ids.map(async (playerId) => {
      const invite = await request.post(invitationsPath, { headers: organizerHeaders, data: { playerId } });
      expect(invite.status()).toBe(201);
      return (await invite.json()).code as string;
    }));
    await test.step("Open the game in both browsers", async () => {
      await enter(page, baseURL, codes[0]);
      await enter(second, baseURL, codes[1]);
    });
    await test.step("Connect the direct call", async () => {
      await page.getByLabel("Коллега").selectOption("engineer-c");
      await button(page, "Позвонить").click();
      await button(second, "Принять").click();
      await expect(callState(page)).toHaveText("На связи", { timeout: 18_000 });
      await expect(callState(second)).toHaveText("На связи");
    });
    await test.step("Measure audio in both directions", async () => {
      for (const [player, peer] of [[page, ids[1]], [second, ids[0]]] as const) {
        await expect.poll(() => signalLevel(player, peer)).toBeGreaterThan(0.002);
      }
    });
    await button(page, "Завершить звонок").click();
    await expect(callState(second)).toHaveText("Звонок завершён");
  } finally {
    await browser.close();
  }
});
