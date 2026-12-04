import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import type { CommunicationCommand, CommunicationsState } from "@sbs/contracts";
import { createCommunications } from "./service";

type Action<Command> = Command extends CommunicationCommand ? Omit<Command, "commandId"> : never;

function setup(audioConfigured = true) {
  const state = new Map<string, CommunicationsState>();
  const retired: string[] = [];
  const zones = new Map([["a", "East"], ["b", "North"], ["c", "North"]]);
  const comms = createCommunications({
    audioConfigured, canEnter: () => false,
    locate: (player) => zones.get(player),
    publish: (player, _link, snapshot) => state.set(player, snapshot),
    retire: (room) => retired.push(room),
  });
  for (const id of zones.keys()) comms.connect(id, id, id, 1000);
  const send = (player: string, action: Action<CommunicationCommand>, commandId = randomUUID()) =>
    comms.execute(player, player, { ...action, commandId }, 1000);

  return { comms, state, send, zones, retired };
}

test("text is isolated, has a stable retry response and survives reconnect without audio", () => {
  const { comms, state, send } = setup(false);
  assert.equal(send("a", { type: "call.start", peerId: "b" }).error, "audio_unavailable");
  const direct = { type: "chat.direct", peerId: "a", text: "Еду к банку" } as const;
  const commandId = randomUUID();
  const first = send("b", direct, commandId);
  assert.ok(first.ok);
  assert.equal(state.get("a")?.messages.length, 1);
  assert.equal(state.get("c")?.messages.length, 0);
  comms.disconnect("b", "b", 2000);
  comms.connect("b", "b", "b", 2000);
  assert.deepEqual(send("b", direct, commandId), first);
  assert.equal(state.get("a")?.messages.length, 1);
  assert.equal(state.get("b")?.messages.length, 1);
  send("b", { type: "chat.local", text: "Северный въезд" });
  assert.equal(state.get("c")?.messages[0].text, "Северный въезд");
  assert.equal(state.get("a")?.messages.length, 1);
  assert.equal(send("a", { type: "voice.location", inside: true }).error, "arrival_required");
  assert.ok(send("a", { type: "voice.mute", peerId: "b", muted: true }).ok);
  comms.disconnect("a", "a", 2200);
  comms.connect("a", "a", "a", 2200);
  assert.deepEqual(state.get("a")?.muted, ["b"]);
  assert.ok(send("a", { type: "comms.report", reason: "disruption", peerId: "b" }).ok);
  assert.equal(comms.reports()[0].reporterId, "a");
});

test("rooms rotate when a member moves or accepts a call and old grants cannot be issued", () => {
  const { comms, state, send, zones, retired } = setup();
  for (const id of ["a", "b", "c"]) send(id, { type: "voice.listen", enabled: true });
  const north = state.get("b")?.voice?.room;
  assert.ok(north);
  assert.equal(state.get("c")?.voice?.room, north);
  assert.notEqual(state.get("a")?.voice?.room, north);
  assert.ok(send("a", { type: "call.start", peerId: "b" }).ok);
  const callId = state.get("b")?.call?.id;
  assert.ok(callId);
  assert.equal(state.get("b")?.call?.status, "incoming");
  assert.equal(send("c", { type: "call.accept", callId }).error, "call_unavailable");
  assert.ok(send("b", { type: "call.accept", callId }).ok);
  assert.equal(state.get("a")?.voice?.room, callId);
  assert.equal(state.get("b")?.voice?.room, callId);
  assert.notEqual(state.get("c")?.voice?.room, north);
  assert.ok(retired.includes(north));
  assert.equal(comms.allowsRoom("c", "c", callId), false);
  assert.equal(comms.allowsRoom("b", "b", north), false);
  send("a", { type: "call.ready", callId });
  assert.equal(state.get("a")?.call?.status, "connecting");
  send("b", { type: "call.ready", callId });
  assert.equal(state.get("a")?.call?.status, "active");
  comms.disconnect("b", "b", 3000);
  assert.equal(state.get("a")?.call?.reason, "disconnected");
  assert.ok(retired.includes(callId));
  assert.equal(comms.allowsRoom("a", "a", callId), false);
  zones.set("c", "East");
  comms.advance(3000);
  assert.equal(state.get("a")?.voice?.room, state.get("c")?.voice?.room);
  assert.ok(send("a", { type: "call.start", peerId: "c" }).ok);
  comms.advance(31_000);
  assert.equal(state.get("a")?.call?.reason, "timeout");
});
