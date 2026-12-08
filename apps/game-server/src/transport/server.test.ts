import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { on, once } from "node:events";
import { test } from "node:test";
import {
  commandResultSchema, communicationResultSchema, communicationsStateSchema, equipmentPath, invitationsPath,
  playerCommandResultSchema, playerSessionPath, voiceGrantPath,
  sessionPath, worldMessageSchema, worldStreamPath,
} from "@sbs/contracts";
import type WebSocket from "ws";
import { buildServer } from "./server";

const key = "test-key";
const endpoint = "/api/v1/worlds/winter-pilot/entities/lamp-01/commands";
const command = { commandId: "lamp-on", type: "setState", lit: true };

test("live city starts green and only shows connected players before scheduling repairable faults", { timeout: 5000 }, async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const interval = 120_000;
  const app = await buildServer(key, false, false, undefined, {
    cityMap: true, liveGame: { atmFaultIntervalMs: interval },
  });
  const sockets: WebSocket[] = [];
  t.after(async () => {
    sockets.forEach((socket) => socket.terminate());
    await app.close();
  });
  async function connect(cookie: string) {
    let messages: ReturnType<typeof on>;
    const socket = await app.injectWS(worldStreamPath, { headers: { cookie } }, {
      onInit(connection) { messages = on(connection, "message"); },
    });
    sockets.push(socket);
    const serverSocket = [...app.websocketServer.clients].at(-1)!;
    return {
      sendSnapshotRequest() { socket.send(JSON.stringify({ type: "requestSnapshot" })); },
      disconnect() { serverSocket.emit("close", 1000, Buffer.alloc(0)); },
      async next() {
        const { value: [raw] } = await messages.next();
        return worldMessageSchema.parse(JSON.parse(raw.toString()));
      },
    };
  }
  const cookie = (response: Awaited<ReturnType<typeof app.inject>>) =>
    response.cookies.map(({ name, value }) => `${name}=${value}`).join("; ");
  const organizer = { authorization: `Bearer ${key}` };
  const observer = await connect(cookie(await app.inject({ method: "POST", url: sessionPath, payload: { key } })));
  const snapshot = await observer.next();
  assert.equal(snapshot.type, "snapshot");
  assert.deepEqual(snapshot.engineers, []);
  assert.ok(snapshot.entities.every(({ kind }) => kind !== "pedestrian" && kind !== "van"));
  const banks = snapshot.locations?.filter((location) => location.kind === "bank");
  assert.equal(banks?.length, 10);
  assert.ok(banks.every((bank) => bank.atmStatus === "working" && bank.atmReport === undefined));
  const cashFault = await app.inject({
    method: "POST", url: equipmentPath, headers: organizer,
    payload: { type: "equipment.setFault", commandId: "cash", equipmentId: "atm-07", faultId: "fault-cash-empty" },
  });
  assert.equal(cashFault.statusCode, 400);

  const invitation = await app.inject({
    method: "POST", url: invitationsPath, headers: organizer, payload: { playerId: "engineer-a" },
  });
  const playerCookie = cookie(await app.inject({
    method: "POST", url: playerSessionPath, payload: { code: invitation.json().code },
  }));
  const player = await connect(playerCookie);
  const joined = await observer.next();
  assert.equal(joined.revision, snapshot.revision + 1);
  assert.equal(joined.type, "engineersChanged");
  assert.deepEqual(joined.engineers.map(({ id }) => id), ["engineer-a"]);
  const playerSnapshot = await player.next();
  assert.equal(playerSnapshot.type, "snapshot");
  assert.equal(playerSnapshot.self?.playerId, "engineer-a");
  const anotherTab = await connect(playerCookie);
  assert.equal((await anotherTab.next()).revision, joined.revision);
  player.disconnect();
  anotherTab.disconnect();
  const left = await observer.next();
  assert.equal(left.type, "engineersChanged");
  assert.deepEqual(left.engineers, []);

  now += interval - 1;
  observer.sendSnapshotRequest();
  assert.equal((await observer.next()).revision, left.revision);
  now += 1;
  observer.sendSnapshotRequest();
  const fault = await observer.next();
  assert.equal(fault.type, "engineersChanged");
  assert.equal(fault.revision, left.revision + 1);
  const broken = fault.locations?.filter((bank) => bank.kind === "bank" && bank.atmStatus === "out_of_service");
  assert.equal(broken?.length, 1);
  assert.equal(broken[0].kind === "bank" && broken[0].atmReport, "offline");
  assert.equal((await observer.next()).revision, fault.revision);
  assert.equal((await (await connect(playerCookie)).next()).revision, fault.revision + 1);
});

test("only an organizer key issues a session or applies commands; the socket needs a session", async (t) => {
  const app = await buildServer(key);
  t.after(() => app.close());
  await app.ready();

  assert.equal((await app.inject({ method: "POST", url: sessionPath, payload: { key: "wrong" } })).statusCode, 401);
  assert.equal((await app.inject({ url: sessionPath })).statusCode, 401);
  assert.equal((await app.inject({ url: worldStreamPath })).statusCode, 401);
  await assert.rejects(app.injectWS(worldStreamPath), /401/);

  const session = await app.inject({ method: "POST", url: sessionPath, payload: { key } });
  assert.equal(session.statusCode, 204);
  assert.equal(session.body, "");
  const cookie = session.cookies[0];
  assert.ok(cookie.httpOnly);
  assert.equal(cookie.sameSite, "Strict");
  const headers = { cookie: cookie.name + "=" + cookie.value };

  assert.equal((await app.inject({ url: sessionPath, headers })).statusCode, 204);
  assert.equal((await app.inject({ url: worldStreamPath, headers })).statusCode, 404);
  assert.equal((await app.inject({ method: "POST", url: endpoint, headers, payload: command })).statusCode, 401);
  assert.equal((await app.inject({
    method: "POST", url: "/api/v1/worlds/winter-pilot/entities", headers,
    payload: {
      commandId: "unauthorized-van", type: "create",
      catalogId: "service-van", entityId: "van-01", spawnTargetId: "spawn-van",
    },
  })).statusCode, 401);

  let firstMessage: ReturnType<typeof once>;
  const socket = await app.injectWS(worldStreamPath, { headers }, {
    onInit(connection) { firstMessage = once(connection, "message"); },
  });
  try {
    const [frame] = await firstMessage!;
    const snapshot = worldMessageSchema.parse(JSON.parse(frame.toString()));
    assert.equal(snapshot.type, "snapshot");
    assert.equal(snapshot.revision, 0);
    const lamp = snapshot.entities.find((entity) => entity.id === "lamp-01");
    assert.ok(lamp?.kind === "lamp" && !lamp.lit);
  } finally {
    socket.terminate();
  }
});

test("replaying a command returns its original result, with no second change or revision", { timeout: 5000 }, async (t) => {
  const app = await buildServer(key);
  let socket: WebSocket | undefined;
  t.after(async () => {
    socket?.terminate();
    await app.close();
  });
  await app.ready();

  const session = await app.inject({ method: "POST", url: sessionPath, payload: { key } });
  const { name, value } = session.cookies[0];
  let messages: ReturnType<typeof on>;
  socket = await app.injectWS(worldStreamPath, { headers: { cookie: name + "=" + value } }, {
    onInit(connection) { messages = on(connection, "message"); },
  });

  async function nextMessage() {
    const { value: [raw] } = await messages.next();
    return worldMessageSchema.parse(JSON.parse(raw.toString()));
  }

  const initial = await nextMessage();
  assert.equal(initial.type, "snapshot");

  const headers = { authorization: "Bearer " + key };
  const first = await app.inject({ method: "POST", url: endpoint, headers, payload: command });
  assert.equal(first.statusCode, 200);
  const firstResult = commandResultSchema.parse(first.json());
  assert.equal(firstResult.revision, initial.revision + 1);
  const change = await nextMessage();
  assert.equal(change.type, "entityChanged");
  assert.equal(change.revision, firstResult.revision);
  assert.ok(change.entity.kind === "lamp" && change.entity.lit);

  const repeated = await app.inject({ method: "POST", url: endpoint, headers, payload: command });
  assert.equal(repeated.statusCode, first.statusCode);
  assert.deepEqual(repeated.json(), firstResult);

  socket.send(JSON.stringify({ type: "requestSnapshot" }));
  const next = await nextMessage();
  assert.equal(next.type, "snapshot");
  assert.equal(next.revision, firstResult.revision);
  const lamp = next.entities.find((entity) => entity.id === "lamp-01");
  assert.ok(lamp?.kind === "lamp" && lamp.lit);
});

test("equipment mutations survive a lost reply and reject stale commands after a reset", { timeout: 5000 }, async (t) => {
  let now = Date.now();
  t.mock.method(Date, "now", () => now);
  const app = await buildServer(key);
  const sockets: WebSocket[] = [];
  t.after(async () => {
    sockets.forEach((socket) => socket.terminate());
    await app.close();
  });
  await app.ready();

  const organizer = { authorization: "Bearer " + key };
  const invite = await app.inject({
    method: "POST", url: invitationsPath, headers: organizer, payload: { playerId: "engineer-a" },
  });
  assert.equal(invite.statusCode, 201);
  const session = await app.inject({ method: "POST", url: playerSessionPath, payload: { code: invite.json().code } });
  assert.equal(session.statusCode, 204);
  const { name, value } = session.cookies[0];

  async function connect() {
    let queue: ReturnType<typeof on>;
    const socket = await app.injectWS(worldStreamPath, { headers: { cookie: name + "=" + value } }, {
      onInit(connection) { queue = on(connection, "message"); },
    });
    sockets.push(socket);
    return {
      socket,
      send(payload: object) { socket.send(JSON.stringify(payload)); },
      async take() {
        const { value: [raw] } = await queue.next();
        assert.doesNotMatch(raw.toString(), /fault-(power-off|link-module|cash-empty|receipts-empty)/);
        return JSON.parse(raw.toString()) as unknown;
      },
    };
  }

  let link = await connect();
  const initial = worldMessageSchema.parse(await link.take());
  assert.equal(initial.type, "snapshot");
  assert.equal(initial.self?.atm, undefined);
  assert.equal(initial.bank?.atmReport, "offline");
  const replace = {
    type: "action.request", equipmentId: "atm-01", commandId: randomUUID(),
    action: "replaceLinkModule", version: 1,
  };
  link.send({ ...replace, commandId: randomUUID(), action: "checkAntenna" });
  const denied = playerCommandResultSchema.parse(await link.take());
  assert.equal(denied.error, "arrival_required");
  assert.equal(denied.revision, initial.revision);

  link.send({ type: "destination.select", destinationId: "branch-01", commandId: randomUUID() });
  const offered = worldMessageSchema.parse(await link.take());
  assert.equal(offered.type, "engineersChanged");
  const offer = offered.self?.travel.offer;
  assert.ok(offer);
  assert.ok(playerCommandResultSchema.parse(await link.take()).ok);
  link.send({ type: "route.confirm", routeId: offer.id, commandId: randomUUID() });
  assert.equal(worldMessageSchema.parse(await link.take()).type, "engineersChanged");
  assert.ok(playerCommandResultSchema.parse(await link.take()).ok);

  now = offer.arrivesAt;
  const reset = {
    type: "equipment.setFault", commandId: "first-reset", equipmentId: "atm-01", faultId: "fault-link-module",
  };
  assert.equal((await app.inject({ method: "POST", url: equipmentPath, payload: reset })).statusCode, 401);
  const accepted = await app.inject({ method: "POST", url: equipmentPath, headers: organizer, payload: reset });
  assert.equal(accepted.statusCode, 200);
  const resetRevision = commandResultSchema.parse(accepted.json()).revision;
  let updated = worldMessageSchema.parse(await link.take());
  while (updated.revision < resetRevision) updated = worldMessageSchema.parse(await link.take());
  assert.equal(updated.type, "engineersChanged");
  assert.equal(updated.self?.atm?.version, replace.version);
  assert.equal(updated.self?.atm?.spareModules, 1);

  link.send(replace);
  const changed = worldMessageSchema.parse(await link.take());
  assert.equal(changed.type, "engineersChanged");
  assert.equal(changed.revision, resetRevision + 1);
  assert.equal(changed.bank?.atmStatus, "out_of_service");
  assert.equal(changed.bank?.atmReport, "offline");
  assert.equal(changed.self?.atm?.spareModules, 0);
  // Capture the first acknowledgement on the wire, then reconnect as a client that did not process it.
  const original = playerCommandResultSchema.parse(await link.take());
  assert.equal(original.ok, true);
  assert.equal(original.revision, changed.revision);
  link.socket.terminate();

  link = await connect();
  const fresh = worldMessageSchema.parse(await link.take());
  assert.equal(fresh.type, "snapshot");
  assert.equal(fresh.revision, original.revision);
  assert.equal(fresh.self?.atm?.spareModules, 0);
  assert.equal(fresh.bank?.atmReport, "offline");
  link.send(replace);
  assert.deepEqual(playerCommandResultSchema.parse(await link.take()), original);

  const repeatedReset = await app.inject({ method: "POST", url: equipmentPath, headers: organizer, payload: reset });
  assert.deepEqual(repeatedReset.json(), accepted.json());
  link.send({ type: "requestSnapshot" });
  const unchanged = worldMessageSchema.parse(await link.take());
  assert.equal(unchanged.type, "snapshot");
  assert.equal(unchanged.revision, original.revision);
  assert.equal(unchanged.self?.atm?.spareModules, 0);

  const secondReset = await app.inject({
    method: "POST", url: equipmentPath, headers: organizer,
    payload: { ...reset, commandId: "second-reset", faultId: "fault-power-off" },
  });
  assert.equal(secondReset.statusCode, 200);
  const next = worldMessageSchema.parse(await link.take());
  assert.equal(next.type, "engineersChanged");
  assert.equal(next.self?.atm?.spareModules, 0);
  link.send({ ...replace, commandId: randomUUID(), action: "restorePower", version: fresh.self?.atm?.version });
  const stale = playerCommandResultSchema.parse(await link.take());
  assert.equal(stale.error, "equipment_changed");
  assert.equal(stale.revision, next.revision);
  link.send({ type: "requestSnapshot" });
  const final = worldMessageSchema.parse(await link.take());
  assert.equal(final.type, "snapshot");
  assert.equal(final.revision, next.revision);
  assert.equal(final.self?.atm?.version, next.self?.atm?.version);
});

test("the text stream stays usable when a configured media server cannot respond", { timeout: 8000 }, async (t) => {
  const app = await buildServer(key, false, false, {
    publicUrl: "ws://127.0.0.1:1",
    apiUrl: "http://127.0.0.1:1",
    apiKey: "test-media",
    secret: "test-media-development-only-secret",
  });
  let socket: WebSocket | undefined;
  t.after(async () => {
    socket?.terminate();
    await app.close();
  });
  await app.ready();

  const organizer = { authorization: "Bearer " + key };
  const invited = await app.inject({
    method: "POST", url: invitationsPath, headers: organizer, payload: { playerId: "engineer-a" },
  });
  const session = await app.inject({
    method: "POST", url: playerSessionPath, payload: { code: invited.json().code },
  });
  const { name, value } = session.cookies[0];
  const headers = { cookie: name + "=" + value };
  let queue: ReturnType<typeof on>;
  socket = await app.injectWS(worldStreamPath, { headers }, {
    onInit(connection) { queue = on(connection, "message"); },
  });
  async function take() {
    const { value: [raw] } = await queue.next();
    return JSON.parse(raw.toString()) as unknown;
  }
  assert.equal(worldMessageSchema.parse(await take()).type, "snapshot");
  socket.send(JSON.stringify({ type: "comms.subscribe" }));
  assert.ok(communicationsStateSchema.parse(await take()).audioConfigured);
  socket.send(JSON.stringify({ type: "voice.listen", enabled: true, commandId: randomUUID() }));
  const voice = communicationsStateSchema.parse(await take()).voice;
  assert.ok(voice);
  assert.ok(communicationResultSchema.parse(await take()).ok);
  const grant = await app.inject({ method: "POST", url: voiceGrantPath, headers, payload: { room: voice.room } });
  assert.equal(grant.statusCode, 503);

  const commandId = randomUUID();
  const chat = { type: "chat.local", text: "Связь по тексту работает", commandId };
  socket.send(JSON.stringify(chat));
  const delivered = communicationsStateSchema.parse(await take());
  assert.equal(delivered.messages[0].id, commandId);
  const result = communicationResultSchema.parse(await take());
  assert.ok(result.ok);
  socket.send(JSON.stringify(chat));
  assert.deepEqual(communicationResultSchema.parse(await take()), result);
});
