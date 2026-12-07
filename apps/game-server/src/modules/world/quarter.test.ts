import assert from "node:assert/strict";
import { test } from "node:test";
import { signalPhaseAt } from "@sbs/contracts";
import type { CreateEntity } from "@sbs/contracts";
import { loadQuarter } from "../../content/quarter";
import { loadNavigationContent } from "../../content/navigation";
import { nextCrossingStart } from "../travel/signal";
import { createQuarter } from "./quarter";

const spawn = {
  commandId: "new-van", type: "create", entityId: "van-01",
  catalogId: "service-van", spawnTargetId: "spawn-van",
} as const;

const move = {
  commandId: "move-van", type: "moveTo", entityId: "van-01", targetId: "bank-parking",
} as const;

const barrier: CreateEntity = {
  commandId: "new-barrier", type: "create", entityId: "barrier-01",
  catalogId: "road-barrier", spawnTargetId: "edge-van-blocked", closesEdgeIds: ["edge-van-blocked"],
};

const startedAt = 5000;

async function fixture() {
  const quarter = await loadQuarter();
  const navigation = await loadNavigationContent(quarter.size);
  const { roads } = navigation;
  const world = createQuarter(quarter, navigation, startedAt);
  const start = roads.nodes.get(spawn.spawnTargetId)!;
  const target = roads.nodes.get(move.targetId)!;
  const open = roads.edges.get("edge-van-open")!;
  const closed = roads.edges.get("edge-van-blocked")!;
  const boundary = startedAt + open.durationSeconds * 1000;

  assert.equal(world.execute(spawn, startedAt).reply.status, 200);
  assert.equal(world.execute(move, startedAt).reply.status, 200);
  return { world, navigation, start, target, open, closed, boundary };
}

test("a late tick uses the original section deadline and the van arrives without a barrier", async () => {
  const { world, start, target, open, closed, boundary } = await fixture();
  const time = startedAt + 500;
  const snapshot = world.snapshot(time);
  const moving = snapshot.entities.find((entity) => entity.id === spawn.entityId);
  assert.ok(moving?.kind === "van" && moving.travel.status === "moving");
  assert.deepEqual({ x: moving.x, y: moving.y }, { x: start.x, y: start.y });
  assert.equal(snapshot.serverTime, time);
  assert.equal(moving.travel.targetId, target.id);
  assert.deepEqual(moving.travel.section, {
    edgeId: open.id, geometry: open.geometry, startsAt: startedAt, endsAt: boundary,
  });
  assert.deepEqual(world.advance(boundary - 1), []);

  const arrivedAt = boundary + closed.durationSeconds * 1000;
  const [next] = world.advance(boundary + 200);
  assert.ok(next?.type === "trafficChanged");
  const continuing = next.entities[0];
  assert.ok(continuing.kind === "van" && continuing.travel.status === "moving");
  assert.deepEqual(continuing.travel.section, {
    edgeId: closed.id, geometry: closed.geometry, startsAt: boundary, endsAt: arrivedAt,
  });
  assert.equal(world.nextTransitionAt(), arrivedAt);

  const [end] = world.advance(arrivedAt + 500);
  assert.ok(end?.type === "trafficChanged");
  const arrived = end.entities[0];
  assert.ok(arrived.kind === "van" && arrived.travel.status === "arrived");
  assert.deepEqual([arrived.x, arrived.y], [target.x, target.y]);
  assert.equal(world.nextTransitionAt(), undefined);
});

test("barrier creation is atomic and repeatable; the van stops at the preceding edge boundary", async () => {
  const { world, open, closed, boundary } = await fixture();
  const time = startedAt + 1000;
  const before = world.snapshot(time);
  const invalidBarrier = world.execute({
    ...barrier, commandId: "invalid-barrier", closesEdgeIds: [closed.id, "unknown"],
  }, time);
  assert.equal(invalidBarrier.reply.status, 400);
  assert.equal(invalidBarrier.change, undefined);
  assert.deepEqual(world.snapshot(time), before);

  const invalidTarget = world.execute({ ...move, commandId: "invalid-goal", targetId: "unknown" }, time);
  assert.equal(invalidTarget.reply.status, 404);
  assert.deepEqual(world.snapshot(time), before);

  const placed = world.execute(barrier, time);
  assert.equal(placed.reply.status, 200);
  assert.ok(placed.change?.type === "trafficChanged");
  assert.equal(placed.change.revision, before.revision + 1);
  assert.ok(placed.change.entities[0].kind === "barrier");
  assert.deepEqual(placed.change.closedEdges, [{ id: closed.id, geometry: closed.geometry, effect: "blocked" }]);
  assert.deepEqual(world.execute(barrier, time), { reply: placed.reply });
  assert.equal(world.snapshot(time).revision, placed.change.revision);
  assert.deepEqual(world.advance(boundary - 1), []);

  const [stopped] = world.advance(boundary);
  assert.ok(stopped?.type === "trafficChanged");
  assert.equal(stopped.revision, placed.change.revision + 1);
  const waiting = stopped.entities[0];
  assert.ok(waiting.kind === "van" && waiting.travel.status === "waiting");
  assert.equal(waiting.travel.reason, "closure");
  assert.equal(waiting.travel.targetId, move.targetId);
  assert.deepEqual({ x: waiting.x, y: waiting.y }, open.geometry.at(-1));

  const closedRoad = world.snapshot(boundary);
  const blockedMove = world.execute({ ...move, commandId: "still-blocked" }, boundary);
  assert.equal(blockedMove.reply.status, 409);
  assert.deepEqual(world.snapshot(boundary), closedRoad);
  assert.deepEqual(world.advance(boundary + 10000), []);
});

test("closing the active edge publishes the barrier and the stationary van together", async () => {
  const { world, open, boundary } = await fixture();
  const middle = startedAt + (boundary - startedAt) / 2;
  const result = world.execute({ ...barrier, spawnTargetId: open.id, closesEdgeIds: [open.id] }, middle);
  assert.ok(result.change?.type === "trafficChanged");
  const [placed, waiting] = result.change.entities;
  assert.ok(placed.kind === "barrier" && waiting.kind === "van" && waiting.travel.status === "waiting");
  assert.equal(result.change.closedEdges[0].id, open.id);
  const [start, end] = open.geometry;
  assert.deepEqual({ x: waiting.x, y: waiting.y }, { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 });
  assert.deepEqual(world.advance(boundary + 10000), []);
});

test("the pedestrian keeps the route at red, crosses on green, and waves at the tree", async () => {
  const { world, navigation, boundary } = await fixture();
  const before = world.snapshot(startedAt);
  const initial = before.entities.find((entity) => entity.id === "ded-moroz-01");
  const signal = before.entities.find((entity) => entity.id === "signal-01");
  assert.ok(initial?.kind === "pedestrian" && initial.travel.status === "idle");
  assert.ok(signal?.kind === "signal");

  const invalidSpawn = world.execute({
    commandId: "invalid-pedestrian", type: "create", entityId: "another-pedestrian",
    catalogId: "ded-moroz-01", spawnTargetId: "spawn-van",
  }, startedAt);
  assert.equal(invalidSpawn.reply.status, 400);
  assert.deepEqual(world.snapshot(startedAt), before);

  const first = navigation.pedestrians.edges.get("edge-fair-passage")!;
  const approach = navigation.pedestrians.edges.get("edge-crossing-approach")!;
  const crossing = navigation.pedestrians.edges.get("edge-cross-01")!;
  const onward = navigation.pedestrians.edges.get("edge-tree-walk")!;
  const sent = world.execute({
    commandId: "move-pedestrian", type: "moveTo", entityId: initial.id, targetId: "tree-01",
  }, startedAt);
  assert.ok(sent.change?.type === "trafficChanged");
  const walking = sent.change.entities[0];
  assert.ok(walking.kind === "pedestrian" && walking.travel.status === "moving");
  assert.equal(walking.travel.section.edgeId, first.id);

  assert.equal(world.execute(barrier, startedAt + 1000).reply.status, 200);
  const atCrossing = startedAt + (first.durationSeconds + approach.durationSeconds) * 1000;
  assert.ok(atCrossing < boundary);
  const red = signalPhaseAt(signal, atCrossing);
  assert.equal(red.allowPedestrians, false);

  const waitingFrame = world.advance(atCrossing).at(-1);
  assert.ok(waitingFrame?.type === "trafficChanged");
  const waiting = waitingFrame.entities[0];
  assert.ok(waiting.kind === "pedestrian" && waiting.travel.status === "waiting");
  assert.equal(waiting.travel.reason, "signal");
  assert.equal(waiting.travel.targetId, "tree-01");
  assert.equal(waiting.travel.resumeAt, red.endsAt);
  assert.deepEqual({ x: waiting.x, y: waiting.y }, crossing.geometry[0]);
  assert.deepEqual(world.advance(red.endsAt - 1), []);

  const [go] = world.advance(red.endsAt);
  assert.ok(go?.type === "trafficChanged");
  const crossingNow = go.entities[0];
  assert.ok(crossingNow.kind === "pedestrian" && crossingNow.travel.status === "moving");
  assert.equal(crossingNow.travel.section.edgeId, crossing.id);
  assert.equal(crossingNow.travel.section.startsAt, red.endsAt);
  assert.equal(signalPhaseAt(signal, red.endsAt).allowPedestrians, true);

  const arrival = red.endsAt + (crossing.durationSeconds + onward.durationSeconds) * 1000;
  world.advance(arrival);
  const end = world.snapshot(arrival);
  const pedestrian = end.entities.find((entity) => entity.id === initial.id);
  assert.ok(pedestrian?.kind === "pedestrian" && pedestrian.travel.status === "arrived");
  assert.equal(pedestrian.travel.targetId, "tree-01");
  assert.deepEqual({ x: pedestrian.x, y: pedestrian.y }, onward.geometry.at(-1));
  const profile = navigation.catalog.get(initial.id);
  assert.ok(profile?.kind === "pedestrian" && profile.arrivalGesture);
  assert.deepEqual(pedestrian.gesture, {
    kind: "wave", startsAt: arrival, endsAt: arrival + profile.arrivalGesture.durationSeconds * 1000,
  });

  const van = end.entities.find((entity) => entity.id === "van-01");
  assert.ok(van?.kind === "van" && van.travel.status === "waiting" && van.travel.reason === "closure");
  assert.equal(end.closedEdges[0].id, "edge-van-blocked");
});

test("a pedestrian arriving too late in a green phase waits for the next green phase", async () => {
  const { world, navigation } = await fixture();
  const signal = world.snapshot(startedAt).entities.find((entity) => entity.id === "signal-01");
  assert.ok(signal?.kind === "signal");
  const red = signalPhaseAt(signal, startedAt);
  const green = signalPhaseAt(signal, red.endsAt);
  const crossing = navigation.pedestrians.edges.get("edge-cross-01")!;
  const duration = crossing.durationSeconds * 1000;
  const lastSafeStart = green.endsAt - duration;
  assert.equal(nextCrossingStart(signal, lastSafeStart, duration), lastSafeStart);
  assert.equal(
    nextCrossingStart(signal, lastSafeStart + 1, duration),
    signalPhaseAt(signal, green.endsAt).endsAt,
  );
});
