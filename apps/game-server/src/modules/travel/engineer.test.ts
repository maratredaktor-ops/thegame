import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import type { PlayerCommand } from "@sbs/contracts";
import { loadEngineerPilot } from "../../content/engineer-trip";
import { loadNavigationContent } from "../../content/navigation";
import { loadQuarter } from "../../content/quarter";
import { createEngineerTravel } from "./engineer";
import { createInvitations } from "../access/invitations";
import { createQuarter } from "../world/quarter";

const start = 10_000;
const player = "engineer-a";

async function fixture() {
  const quarter = await loadQuarter();
  const navigation = await loadNavigationContent(quarter.size);
  const pilot = await loadEngineerPilot(navigation);
  const world = createQuarter(quarter, navigation, start, pilot);
  world.activateEngineer(player);
  world.activateEngineer("engineer-b");
  return { world, pilot };
}

type Game = Awaited<ReturnType<typeof fixture>>["world"];

function go(world: Game, action: Omit<Extract<PlayerCommand, { type: "destination.select" }>, "commandId">, now: number) {
  assert.ok(world.executePlayer(player, { ...action, commandId: randomUUID() }, now).reply.ok);
  const offer = world.snapshot(now, player).self?.travel.offer;
  assert.ok(offer);
  assert.ok(world.executePlayer(player, { commandId: randomUUID(), type: "route.confirm", routeId: offer.id }, now).reply.ok);
  const travel = world.snapshot(now, player).self!.travel;
  assert.equal(travel.status, "moving");
  assert.ok(travel.route?.length && travel.arrivesAt && travel.tripId);
  return travel;
}

test("a detour preserves the current interval and the trip identity; only the owner receives the route", async () => {
  const { world } = await fixture();
  const travel = go(world, { type: "destination.select", destinationId: "branch-01" }, start);
  const interval = travel.route![0];
  const at = start + 2000;
  world.advance(at);
  const result = world.execute({ type: "roadEvent.activate", eventId: "event-accident-01", commandId: "close-next" }, at);
  assert.equal(result.reply.status, 200);
  const owner = world.snapshot(at, player);
  const observer = world.snapshot(at, "engineer-b");
  assert.equal(observer.self?.playerId, "engineer-b");
  assert.equal(observer.self?.travel.route, undefined);
  assert.deepEqual(observer.engineers.find(({ id }) => id === player)?.travel,
    { status: "moving", section: interval });
  const disrupted = owner.self!.travel;
  assert.equal(disrupted.arrivesAt, undefined);
  assert.ok(disrupted.offer && disrupted.reason);

  const changedAt = at + 1000;
  const accepted = world.executePlayer(player, {
    type: "route.detour.confirm", routeId: disrupted.offer.id, commandId: randomUUID(),
  }, changedAt);
  assert.ok(accepted.reply.ok);
  const detour = world.snapshot(changedAt, player).self!.travel;
  assert.equal(detour.tripId, travel.tripId);
  assert.equal(detour.arrivesAt, disrupted.offer.arrivesAt);
  assert.deepEqual(detour.route?.[0], interval);
  assert.equal(detour.route?.some((part) => part.edgeId === "edge-blocked"), false);

  world.advance(detour.arrivesAt!);
  assert.equal(world.snapshot(detour.arrivesAt!, player).self?.travel.status, "arrived");
});

test("reopening the only available route offers a continuation without starting it", async () => {
  const { world, pilot } = await fixture();
  const trip = go(world, { type: "destination.select", destinationId: "branch-01" }, start);
  const at = start + 1500;
  const id = "event-no-detour-01";
  world.execute({ type: "roadEvent.activate", eventId: id, commandId: "close-all" }, at);
  const boundary = trip.route![0].endsAt;
  world.advance(boundary);
  const before = world.snapshot(boundary, player).self!.travel;
  assert.equal(before.status, "waiting");
  assert.equal(before.offer, undefined);
  assert.equal(before.arrivesAt, undefined);

  const openAt = at + pilot.events.find((event) => event.id === id)!.durationSeconds * 1000;
  world.advance(openAt);
  const after = world.snapshot(openAt, player).self!.travel;
  assert.equal(after.status, "waiting");
  assert.ok(after.offer);
  assert.equal(after.tripId, trip.tripId);
  assert.equal(world.snapshot(openAt + 1000, player).self!.travel.status, "waiting");

  const accepted = world.executePlayer(player, {
    type: "route.detour.confirm", routeId: after.offer.id, commandId: randomUUID(),
  }, openAt + 1000);
  assert.ok(accepted.reply.ok);
  const continued = world.snapshot(openAt + 1000, player).self!.travel;
  assert.equal(continued.tripId, trip.tripId);
  world.advance(continued.arrivesAt!);
  assert.equal(world.snapshot(continued.arrivesAt!, player).self?.travel.status, "arrived");
});

test("an active road closure freezes the car and resumes from that point after confirmation", async () => {
  const { world, pilot } = await fixture();
  const original = go(world, { type: "destination.select", destinationId: "branch-01" }, start);
  const at = original.route![0].endsAt + 3000;
  world.advance(at);
  const id = "event-accident-01";
  world.execute({ type: "roadEvent.activate", eventId: id, commandId: "close-current" }, at);
  const blocked = world.snapshot(at, player);
  const frozen = blocked.engineers.find(({ id }) => id === player)!;
  assert.equal(blocked.self?.travel.status, "waiting");
  assert.equal(blocked.self?.travel.offer, undefined);

  const openAt = at + pilot.events.find((event) => event.id === id)!.durationSeconds * 1000;
  world.advance(openAt);
  const offer = world.snapshot(openAt, player).self!.travel.offer;
  assert.ok(offer);
  assert.deepEqual(offer.geometry[0], { x: frozen.x, y: frozen.y });
  assert.ok(world.executePlayer(player, {
    type: "route.detour.confirm", routeId: offer.id, commandId: randomUUID(),
  }, openAt).reply.ok);
  const continued = world.snapshot(openAt, player).self!.travel;
  assert.equal(continued.tripId, original.tripId);
  assert.equal(continued.route?.[0].startsAt, openAt);
});

test("invitations restore the logical session and revoke its old credential", async () => {
  const { pilot } = await fixture();
  const access = createInvitations(pilot.engineers);
  const invitation = access.issue(player, start)!;
  assert.equal(invitation.expiresAt, start + 24 * 60 * 60 * 1000);
  assert.equal(access.redeem("not-issued", undefined, start), undefined);
  assert.equal(access.redeem(invitation.code, undefined, invitation.expiresAt), undefined);
  const initial = access.redeem(invitation.code, undefined, start)!;
  const old = initial.session.token;
  const id = initial.session.id;
  const sameBrowser = access.redeem(invitation.code, old, start + 1500)!;
  assert.equal(sameBrowser.session.token, old);
  const replacement = access.redeem(invitation.code, undefined, start + 2000)!;
  assert.equal(replacement.session.id, id);
  assert.equal(replacement.revokedToken, old);
  assert.equal(access.lookup(old, start + 2000), undefined);
  assert.equal(replacement.session.expiresAt, start + 8 * 60 * 60 * 1000);
  assert.equal(access.expire(replacement.session.expiresAt)[0].playerId, player);
  assert.equal(access.redeem(invitation.code, undefined, replacement.session.expiresAt), undefined);
});

test("delays stack and expire on the remaining path without restarting the current leg", async () => {
  const quarter = await loadQuarter();
  const navigation = await loadNavigationContent(quarter.size);
  const pilot = await loadEngineerPilot(navigation);
  pilot.events.push(
    { id: "delay-one", effect: "delayed", edgeIds: ["edge-open"], reason: "Первая задержка", extraSeconds: 6, durationSeconds: 3 },
    { id: "delay-two", effect: "delayed", edgeIds: ["edge-open"], reason: "Вторая задержка", extraSeconds: 4, durationSeconds: 10 },
    { id: "block-current", effect: "blocked", edgeIds: ["edge-open"], reason: "Закрыто", durationSeconds: 3 },
  );
  const travel = createEngineerTravel(pilot, navigation.roads, new Set());
  travel.activate(player);
  assert.equal(travel.command(player, { type: "destination.select", destinationId: "branch-01", commandId: randomUUID() }, start), undefined);
  const routeId = travel.view(player)!.travel.offer!.id;
  assert.equal(travel.command(player, { type: "route.confirm", routeId, commandId: randomUUID() }, start), undefined);
  const original = travel.view(player)!.travel;
  const at = start + 3500;
  const position = travel.position(player, at);
  travel.activateEvent("delay-one", at);
  const delayed = travel.view(player)!.travel;
  assert.deepEqual(travel.position(player, at), position);
  assert.equal(delayed.arrivesAt, original.arrivesAt! + 4500);
  assert.equal(delayed.tripId, original.tripId);
  assert.equal(delayed.offer, undefined);

  travel.activateEvent("delay-two", at);
  const stacked = travel.view(player)!.travel;
  assert.equal(stacked.arrivesAt, original.arrivesAt! + 7500);
  assert.equal(stacked.delay, "Первая задержка, Вторая задержка");

  const expires = at + 3000;
  const before = travel.position(player, expires);
  travel.advance(expires);
  const after = travel.view(player)!.travel;
  assert.deepEqual(travel.position(player, expires), before);
  assert.equal(after.arrivesAt, stacked.arrivesAt! - 3750);
  assert.equal(after.delay, "Вторая задержка");
  assert.deepEqual(after.route![0].geometry[0], { x: before!.x, y: before!.y });
  assert.equal(after.tripId, original.tripId);

  travel.activateEvent("block-current", expires + 100);
  const blocked = travel.view(player)!.travel;
  assert.equal(blocked.status, "waiting");
  assert.equal(blocked.reason, "Закрыто");
  assert.equal(blocked.arrivesAt, undefined);
});
