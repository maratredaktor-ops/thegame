import { readFile, mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium, expect, request } from "@playwright/test";
import { instrumentPilot } from "./browser.mjs";

const { PILOT_URL, PILOT_ORGANIZER_KEY_FILE, PILOT_HUMAN_INVITES_FILE } = process.env;
if (!PILOT_URL || !PILOT_ORGANIZER_KEY_FILE) {
  throw new Error("Укажите PILOT_URL и PILOT_ORGANIZER_KEY_FILE");
}
const origin = new URL(PILOT_URL);
const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname);
const smoke = process.env.PILOT_LOCAL_SMOKE === "1";
const forceRelay = process.env.PILOT_FORCE_TURN === "1";
const duration = Number(process.env.PILOT_SECONDS ?? (smoke ? "45" : "1800"));
const usableUrl = origin.protocol === "https:" || (loopback && origin.protocol === "http:");
if (!usableUrl || origin.username || origin.password || (smoke && !loopback) ||
    !Number.isInteger(duration) || duration < 10 || (!loopback && duration < 1800)) {
  throw new Error("Укажите URL отдельного HTTPS-стенда или локальный URL для проверки");
}

const key = (await readFile(PILOT_ORGANIZER_KEY_FILE, "utf8")).trim();
if (!key) throw new Error("Файл ключа организатора пуст");
const phrases = Object.fromEntries(await Promise.all(["direct", "local"].map(async (name) =>
  [name, (await readFile(new URL(`./fixtures/${name}.mp3`, import.meta.url))).toString("base64")])));
const ids = Array.from({ length: 7 }, (_, index) => `pilot-0${index + 1}`);
const humanIds = ["engineer-a", "engineer-b", "engineer-c"];
const invitationsPath = "/api/v1/organizer/invitations";
const reportFile = process.env.PILOT_REPORT_FILE ?? ".playwright-results/pilot-073.json";
const turnSamples = [];
const voiceSamples = [];
const actionSamples = [];
const callSetupSamples = [];
const failures = [];
const occupancy = [];
const journalPath = "/api/v1/organizer/journal";
const button = (page, name) => page.getByRole("button", { name, exact: true });
const voiceButton = (page) => button(page, "Удерживайте, чтобы говорить");
const readState = (page) => page.evaluate(() => window.pilotProbe.state());
const stop = new AbortController();
process.once("SIGINT", () => stop.abort());
process.once("SIGTERM", () => stop.abort());

const routes = [
  [
    ["к парковке", "Открыть парковку", "Поднять шлагбаум", "Состояние шлагбаума", "Шлагбаум открыт"],
    ["к АЗС", "Открыть АЗС", "Заправить фургон", "Топливо", "100%"],
    ["к автомойке", "Открыть автомойку", "Вымыть фургон", "Чистота фургона", "Чистый"],
  ],
  [
    ["к складу", "Открыть склад", "Получить комплект", "Результат операции", "Комплект получен"],
    ["к офису", "Открыть офис", "Сдать комплект", "Результат операции", "Комплект принят"],
  ],
  [["к банку"]],
];

async function invite(api, playerId) {
  const response = await api.post(invitationsPath, { data: { playerId } });
  if (response.status() !== 201) throw new Error(`Приглашение для ${playerId} вернуло HTTP ${response.status()}`);
  const result = await response.json();
  if (typeof result.code !== "string") throw new Error(`Приглашение для ${playerId} пустое`);
  return result.code;
}

async function setupPlayer(browser, api, id) {
  const context = await browser.newContext();
  await context.addInitScript(instrumentPilot, { phrases, forceRelay });
  const page = await context.newPage();
  const code = await invite(api, id);
  await page.goto(new URL("/pilot", origin).href);
  await button(page, "Инженер").click();
  await page.getByLabel("Код приглашения").fill(code);
  await button(page, "Войти").click();
  await expect.poll(async () => (await readState(page)).self?.playerId).toBe(id);
  await button(page, "Связь").click();
  return { id, page, routeIndex: 0, traveling: false, lastCall: "", listening: false, reloaded: false };
}

async function joinLocal(client) {
  if (client.listening) return;
  await button(client.page, "Включить локальный голос").click();
  await expect(voiceButton(client.page)).toBeEnabled({ timeout: 15_000 });
  client.listening = true;
}

async function play(client, mode, listener) {
  const receiver = listener?.page.locator(`audio[data-voice-peer="${client.id}"]`);
  if (receiver) await receiver.waitFor({ state: "attached", timeout: 9000 });
  const heard = listener?.page.evaluate((id) => window.pilotProbe.listen(id), client.id);
  const speech = await client.page.evaluate((kind) => window.pilotProbe.speak(kind), mode);
  let sample;
  if (heard) {
    const at = await heard;
    if (at === undefined) throw new Error(`Тестовая фраза ${mode} не дошла от ${client.id} к ${listener.id}`);
    sample = { receivedAt: Math.round(at), from: client.id, to: listener.id, mode, ms: Math.max(0, Math.round(at - speech.at)) };
    voiceSamples.push(sample);
    if (forceRelay) {
      for (const peer of [client, listener]) {
        const pairs = await peer.page.evaluate(() => window.pilotProbe.rtc());
        if (!pairs.length || pairs.some(({ relayed }) => !relayed)) {
          throw new Error(`Для ${peer.id} не подтверждена передача через TURN`);
        }
        turnSamples.push({ playerId: peer.id, mode, pairs });
      }
    }
  }
  await sleep(Math.ceil(speech.durationMs));
  return sample;
}

async function handleCall(client, clients, state) {
  const call = state.comms?.call;
  if (call?.status === "incoming") {
    await button(client.page, "Принять").click();
    return true;
  }
  if (call?.status === "active" && call.id !== client.lastCall) {
    client.lastCall = call.id;
    if (client.callStartedAt) {
      callSetupSamples.push(Math.round(performance.now() - client.callStartedAt));
      client.callStartedAt = undefined;
    }
    await play(client, "direct", clients.find(({ id }) => id === call.peerId));
    if (client === clients[5] && call.peerId === clients[6].id) {
      // The scripted caller gives the other participant time to finish its reply.
      await sleep(2500);
      await button(client.page, "Завершить звонок").click();
    }
  }
  return !!call && call.status !== "ended";
}

async function travel(client, route, state) {
  if (!route) return;
  const { page } = client;
  const [destination, entrance, action, result, text] = route;
  if (!client.traveling) {
    if (!await page.getByRole("region", { name: "Смартфон инженера" }).isVisible()) {
      await button(page, "Смартфон").click();
    }
    await button(page, "Построить маршрут " + destination).click();
    await button(page, "Подтвердить выезд").click();
    client.traveling = true;
    return;
  }
  if (state.self?.travel.status !== "arrived") return;
  if (entrance) {
    await button(page, entrance).click();
    await page.evaluate(({ label, text }) => window.pilotProbe.watchResult({ label, text }), { label: result, text });
    await button(page, action).click();
    await expect(page.getByLabel(result, { exact: true })).toHaveText(text);
    let outcome;
    await expect.poll(async () => {
      const state = await readState(page);
      outcome = state.actionResult;
      return outcome?.shownAt !== undefined && outcome.commandId === state.lastActionId;
    }).toBe(true);
    actionSamples.push({
      commandId: outcome.commandId, playerId: client.id, action, ms: Math.round(outcome.shownAt - outcome.sentAt),
    });
  }
  client.traveling = false;
  client.routeIndex += 1;
}

async function worker(client, index, clients, deadline) {
  let nextLocal = Date.now() + 10_000;
  let nextCall = Date.now() + 1000;
  let textSent = false;
  while (!stop.signal.aborted && Date.now() < deadline) {
    const state = await readState(client.page);
    const busy = await handleCall(client, clients, state);
    if (!busy && index < 3) {
      if (index === 2 && state.self?.travel.status === "moving" && !client.reloaded) {
        client.reloaded = true;
        await client.page.reload();
        await expect.poll(async () => (await readState(client.page)).self?.travel.tripId).toBe(state.self.travel.tripId);
        await button(client.page, "Связь").click();
      }
      await travel(client, routes[index][client.routeIndex], state);
    } else if (!busy) {
      await joinLocal(client);
      if (index === 5 && Date.now() >= nextCall) {
        nextCall = Date.now() + 60_000;
        await client.page.getByLabel("Коллега").selectOption(clients[6].id);
        client.callStartedAt = performance.now();
        await button(client.page, "Позвонить").click();
      }
      if (index === 3 && !textSent) {
        textSent = true;
        await button(client.page, "Локальный чат").click();
        await client.page.getByLabel("Сообщение", { exact: true }).fill("Проверяю уличный голос у северного въезда");
        await button(client.page, "Отправить сообщение").click();
      }
      if (index === 3 && Date.now() >= nextLocal &&
          (await readState(clients[4].page)).comms?.voice?.mode === "local") {
        nextLocal = Date.now() + 40_000;
        await client.page.bringToFront();
        const ptt = voiceButton(client.page);
        await expect(ptt).toBeEnabled({ timeout: 15_000 });
        await ptt.focus();
        const heldAt = Date.now();
        await client.page.keyboard.down("Space");
        try {
          const sample = await play(client, "local", clients[4]);
          sample.fromPushMs = sample.receivedAt - heldAt;
        } finally {
          await client.page.keyboard.up("Space");
        }
      }
    }
    await sleep(250);
  }
}

function percentile(samples) {
  if (!samples.length) return null;
  const ordered = [...samples].sort((a, b) => a - b);
  return ordered[Math.ceil(ordered.length * 0.95) - 1];
}

async function uiLatencies(clients) {
  const tabs = await Promise.all(clients.map(async ({ page }) => {
    const { rendered, acknowledgements } = await page.evaluate(() => window.pilotProbe.metrics());
    return { rendered: new Map(rendered), acknowledgements };
  }));
  return tabs.flatMap(({ acknowledgements }, sender) => acknowledgements.flatMap(([revision, at]) => {
    const samples = tabs.flatMap(({ rendered }, observer) => {
      const shown = rendered.get(revision);
      return sender === observer || shown === undefined ? [] : [Math.max(0, Math.round(shown - at))];
    });
    return samples;
  }));
}

async function getJournal(api) {
  const response = await api.get(journalPath);
  if (!response.ok()) throw new Error(`Журнал вернул HTTP ${response.status()}`);
  return (await response.json()).events;
}

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_EXECUTABLE,
  args: ["--autoplay-policy=no-user-gesture-required", "--disable-backgrounding-occluded-windows"],
});
const api = await request.newContext({ baseURL: origin.href, extraHTTPHeaders: { Authorization: "Bearer " + key } });
let clients = [];
let elapsedSeconds = 0;
const version = browser.version();
try {
  if (PILOT_HUMAN_INVITES_FILE) {
    await writeFile(PILOT_HUMAN_INVITES_FILE, "", { flag: "wx", mode: 0o600 });
    const rows = await Promise.all(humanIds.map(async (id) => id + "\t" + await invite(api, id)));
    await writeFile(PILOT_HUMAN_INVITES_FILE, rows.join("\n") + "\n");
  }
  clients = await Promise.all(ids.map((id) => setupPlayer(browser, api, id)));
  const expected = smoke ? 7 : 10;
  console.log(`Вошли семь автоматизированных инженеров. Жду ${expected} участников.`);
  const joinDeadline = Date.now() + (smoke ? 20_000 : 900_000);
  while ((await readState(clients[3].page)).count !== expected) {
    if (stop.signal.aborted || Date.now() >= joinDeadline) throw new Error("Прогон остановлен до сбора участников");
    await sleep(1000);
  }

  const startId = (await getJournal(api)).at(-1)?.id ?? 0;
  const started = Date.now();
  const deadline = started + duration * 1000;
  const operations = clients.map(async (client, index) => {
    try {
      await worker(client, index, clients, deadline);
    } catch (error) {
      failures.push({ playerId: client.id, error: error.message.split("\n")[0] });
      stop.abort();
    }
  });
  while (Date.now() < deadline && !stop.signal.aborted) {
    const state = await readState(clients[3].page);
    occupancy.push(state.count ?? 0);
    await sleep(1000);
  }
  await Promise.all(operations);
  elapsedSeconds = Math.round((Date.now() - started) / 1000);
  const activities = (await getJournal(api)).filter(({ id }) => id > startId);
  const applied = activities.filter(({ type, commandId }) => commandId &&
    ["action.applied", "inventory.collected", "inventory.delivered"].includes(type));
  if (new Set(applied.map(({ sessionId, commandId }) => sessionId + commandId)).size !== applied.length) {
    failures.push({ error: "Обнаружена повторная запись применения команды" });
  }
  if (actionSamples.some(({ playerId, commandId }) => !applied.some((row) =>
    row.playerId === playerId && row.commandId === commandId))) {
    failures.push({ error: "Подтверждённое действие отсутствует в журнале" });
  }
  const world = await uiLatencies(clients);
  const report = {
    target: smoke ? "local-smoke" : duration < 1800 ? "rehearsal" : "acceptance", url: origin.origin, browser: version, elapsedSeconds,
    startedAt: new Date(started).toISOString(),
    automatedPlayers: clients.length, connectedMin: occupancy.length ? Math.min(...occupancy) : null,
    connectedMax: occupancy.length ? Math.max(...occupancy) : null,
    connectedSamples: occupancy, mediaConfirmedPlayers: [...new Set(voiceSamples.flatMap(({ from, to }) => [from, to]))],
    voice: { samples: voiceSamples, p95Ms: percentile(voiceSamples.map(({ ms }) => ms)), callSetupSamples },
    world: { samples: world, p95Ms: percentile(world) },
    location: { samples: actionSamples, p95Ms: percentile(actionSamples.map(({ ms }) => ms)) },
    turn: forceRelay ? turnSamples : undefined,
    journalMutations: applied.length, failures,
  };
  await mkdir(dirname(reportFile), { recursive: true });
  await writeFile(reportFile, JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
  console.log(`Отчёт прогона сохранён в ${reportFile}`);
  if (failures.length || stop.signal.aborted || !voiceSamples.some(({ mode }) => mode === "direct") ||
      !voiceSamples.some(({ mode }) => mode === "local")) process.exitCode = 1;
} finally {
  await api.dispose();
  await browser.close();
}
