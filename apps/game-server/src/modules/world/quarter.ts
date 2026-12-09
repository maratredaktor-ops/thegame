import { randomInt } from "node:crypto";
import { samplePolyline } from "@sbs/contracts";
import type {
  ActivateRoadEvent, ClosedEdge, CommandResult, CreateEntity, EngineerView, EntityCommand, Location,
  MobileEntity, PedestrianSignal, PlayerCommand, PlayerCommandResult,
  Quarter, RoadBarrier, TravelSection, Van, WorldChange, WorldSnapshot,
} from "@sbs/contracts";
import type {
  NavigationContent, NavigationEdge, NavigationNode, PedestrianProfile,
} from "../../content/navigation";
import type { EngineerPilot, ResetEquipment } from "../../content/engineer-trip";
import { createSupplies } from "../inventory/supplies";
import { createAtm } from "../locations/atm";
import { createVehicleServices } from "../locations/vehicle";
import { createEngineerTravel } from "../travel/engineer";
import type { EngineerArrival } from "../travel/engineer";
import { findRoute } from "../travel/route";
import { nextCrossingStart } from "../travel/signal";

export type OrganizerCommand = CreateEntity | ActivateRoadEvent | ResetEquipment | (EntityCommand & { entityId: string });

type EngineerUpdate = Extract<WorldChange, { type: "engineersChanged" }> & {
  privateViews: ReadonlyMap<string, EngineerView>;
};
export type WorldUpdate = Exclude<WorldChange, { type: "engineersChanged" }> | EngineerUpdate;

type Rejection = { status: 400 | 404 | 409; body: { error: string } };
type Reply = { status: 200; body: CommandResult } | Rejection;

interface Trip {
  edges: [NavigationEdge, ...NavigationEdge[]];
  target: NavigationNode;
  section: TravelSection;
  waitingFor?: string;
}

function rejected(status: Rejection["status"], error: string): Rejection {
  return { status, body: { error } };
}

function destination(target: NavigationNode) {
  return { targetId: target.id, targetLabel: target.label };
}

function transitionAt(trip: Trip) {
  return trip.waitingFor ? trip.section.startsAt : trip.section.endsAt;
}

const noRoadClosures = new Set<string>();

export function createQuarter(
  content: Quarter, navigation: NavigationContent, startedAt: number, pilot?: EngineerPilot,
  onEngineerArrival?: (arrival: EngineerArrival) => void,
  liveGame?: { atmFaultIntervalMs: number },
) {
  const { roads, pedestrians, catalog } = navigation;
  let revision = 0;
  const entities = new Map(content.entities.map((entity) => [entity.id, entity]));
  const results = new Map<string, Reply>();
  const trips = new Map<string, Trip>();
  const travelerNodes = new Map<string, string>();
  const pedestrianProfiles = new Map<string, PedestrianProfile>();
  const signals = new Map<string, PedestrianSignal>();
  const blocked = new Set<string>();
  const closedEdges = new Map<string, ClosedEdge>();
  const vehicles = pilot && createVehicleServices(pilot);
  const engineers = pilot && createEngineerTravel(pilot, roads, blocked, onEngineerArrival, vehicles?.closedGates);
  const supplies = pilot && engineers && createSupplies(pilot, engineers.isAt);
  const banks = pilot?.locations.filter((location) => location.kind === "bank") ?? [];
  const spares = new Map(pilot?.engineers.map((engineer) => [engineer.id, engineer.spareLinkModules]));
  const atms = new Map(banks.map((bank) => [bank.atm.id, createAtm(bank, engineers!.isAt, spares, !liveGame)]));
  let nextAtmFaultAt = liveGame && startedAt + liveGame.atmFaultIntervalMs;
  const selectedItems = new Map<string, string>();

  function locationState() {
    if (!pilot) return {};
    const supplyLocations = supplies!.locations();
    const publicBanks = banks.map(({ atm, ...bank }) => ({ ...bank, ...atms.get(atm.id)!.publicStatus() }));
    const locations: Location[] = [...publicBanks, ...supplyLocations];
    for (const location of pilot.locations) {
      if (location.kind === "parking") {
        const { gateEdgeId, ...parking } = location;
        locations.push({ ...parking, gateOpen: !vehicles!.closedGates.has(gateEdgeId) });
      } else if (location.kind === "fuel" || location.kind === "wash") {
        locations.push(location);
      }
    }
    const { kind: _kind, ...bank } = publicBanks[0];
    return { bank, supplyLocations, locations };
  }

  function availableItems(view: EngineerView) {
    const cargo = supplies?.view(view.playerId);
    return [...view.tools ?? [], ...(cargo?.quantity ? [{ id: cargo.id, label: cargo.label }] : [])];
  }

  function selectItem(playerId: string, id: string) {
    const view = engineers?.view(playerId);
    if (!view || !availableItems(view).some((item) => item.id === id)) return { error: "item_unavailable" };
    const changed = selectedItems.get(playerId) !== id;
    selectedItems.set(playerId, id);
    return { changed };
  }

  function playerDetails(view: EngineerView): EngineerView {
    const { playerId, travel } = view;
    const bank = banks.find(({ id }) => id === travel.destinationId);
    return {
      ...view, atm: bank && atms.get(bank.atm.id)?.panel(playerId), cargo: supplies?.view(playerId),
      vehicle: vehicles?.view(playerId), selectedItem: availableItems(view).find(({ id }) => id === selectedItems.get(playerId)),
    };
  }

  function publishEngineers(): EngineerUpdate {
    const { engineers: markers, roadEvents } = engineers!.publicState();
    const privateViews = engineers!.privateState();
    for (const [id, view] of privateViews) {
      privateViews.set(id, playerDetails(view));
    }
    return {
      type: "engineersChanged", worldId: content.worldId, revision: ++revision,
      engineers: markers, roadEvents, ...locationState(), privateViews,
    };
  }

  function spawn(id: string, kind: MobileEntity["kind"], label: string, node: NavigationNode): MobileEntity {
    const graph = kind === "van" ? roads : pedestrians;
    const outgoing = graph.outgoing.get(node.id)?.[0];
    const heading = outgoing ? samplePolyline(outgoing.geometry, 0).heading : 0;
    travelerNodes.set(id, node.id);
    return { kind, id, label, x: node.x, y: node.y, heading, travel: { status: "idle" } };
  }

  for (const definition of navigation.signals.values()) {
    if (entities.has(definition.id)) throw new Error("Повтор идентификатора: " + definition.id);
    const signal: PedestrianSignal = { ...definition, kind: "signal", startsAt: startedAt };
    signals.set(signal.id, signal);
    entities.set(signal.id, signal);
  }
  for (const { id, profile, node } of liveGame ? [] : navigation.initial) {
    if (entities.has(id)) throw new Error("Повтор идентификатора: " + id);
    pedestrianProfiles.set(id, profile);
    entities.set(id, spawn(id, "pedestrian", profile.label, node));
  }

  function publishTraffic(changed: (MobileEntity | RoadBarrier)[], closures: ClosedEdge[] = []): WorldUpdate {
    for (const entity of changed) entities.set(entity.id, entity);
    for (const closure of closures) {
      blocked.add(closure.id);
      closedEdges.set(closure.id, closure);
    }
    return {
      type: "trafficChanged", worldId: content.worldId, revision: ++revision,
      entities: changed, closedEdges: closures,
    };
  }

  function travelerOnTrip(id: string) {
    const entity = entities.get(id);
    if (entity?.kind !== "van" && entity?.kind !== "pedestrian") throw new Error("Поездка без сущности: " + id);
    return entity;
  }

  function through(edges: Trip["edges"], target: NavigationNode, now: number): Trip {
    const edge = edges[0];
    const duration = edge.durationSeconds * 1000;
    const signal = edge.signalId ? signals.get(edge.signalId) : undefined;
    const startsAt = signal ? nextCrossingStart(signal, now, duration) : now;
    return {
      edges, target,
      section: { edgeId: edge.id, geometry: edge.geometry, startsAt, endsAt: startsAt + duration },
      waitingFor: startsAt > now ? signal?.id : undefined,
    };
  }

  function begin(entity: MobileEntity, trip: Trip): MobileEntity {
    trips.set(entity.id, trip);
    travelerNodes.delete(entity.id);
    const goal = destination(trip.target);
    const travel: MobileEntity["travel"] = trip.waitingFor
      ? { status: "waiting", ...goal, reason: "signal", signalId: trip.waitingFor, resumeAt: trip.section.startsAt }
      : { status: "moving", ...goal, section: trip.section };
    const position = samplePolyline(trip.section.geometry, 0);
    return entity.kind === "pedestrian"
      ? { ...entity, ...position, travel, gesture: undefined }
      : { ...entity, ...position, travel };
  }

  function stopAtClosure(van: Van, trip: Trip, at: number): Van {
    trips.delete(van.id);
    const { startsAt, endsAt, geometry } = trip.section;
    return {
      ...van,
      ...samplePolyline(geometry, (at - startsAt) / (endsAt - startsAt)),
      travel: { status: "waiting", ...destination(trip.target), reason: "closure" },
    };
  }

  function arrive(entity: MobileEntity, node: NavigationNode, heading: number, at: number): MobileEntity {
    trips.delete(entity.id);
    travelerNodes.set(entity.id, node.id);
    const position = { x: node.x, y: node.y, heading };
    const travel = { status: "arrived", ...destination(node) } as const;
    if (entity.kind === "van") return { ...entity, ...position, travel };

    const profile = pedestrianProfiles.get(entity.id);
    const action = profile?.arrivalGesture;
    const gesture = action?.targetId === node.id
      ? { kind: action.kind, startsAt: at, endsAt: at + action.durationSeconds * 1000 }
      : undefined;
    return { ...entity, ...position, travel, gesture };
  }

  function create(command: CreateEntity, now: number): WorldUpdate | Rejection {
    if (entities.has(command.entityId)) return rejected(409, "entity_id_taken");
    const entry = catalog.get(command.catalogId);
    if (!entry) return rejected(404, "catalog_entry_not_found");

    if (entry.kind !== "barrier") {
      if (liveGame) return rejected(400, "npc_disabled");
      const graph = entry.kind === "van" ? roads : pedestrians;
      const node = graph.nodes.get(command.spawnTargetId);
      if (!node || command.closesEdgeIds) return rejected(400, "invalid_spawn_target");
      if (entry.kind === "pedestrian") pedestrianProfiles.set(command.entityId, entry);
      return publishTraffic([spawn(command.entityId, entry.kind, entry.label, node)]);
    }

    const closingIds = new Set(command.closesEdgeIds);
    const barrierEdge = roads.edges.get(command.spawnTargetId);
    if (!barrierEdge || !closingIds.has(barrierEdge.id)) return rejected(400, "invalid_barrier_edge");

    const closures: ClosedEdge[] = [];
    for (const id of closingIds) {
      const edge = roads.edges.get(id);
      if (!edge?.closable) return rejected(400, "invalid_barrier_edge");
      if (!blocked.has(id)) closures.push({ id, geometry: edge.geometry, effect: "blocked" });
    }

    const barrier: RoadBarrier = {
      kind: "barrier", id: command.entityId, label: entry.label,
      ...samplePolyline(barrierEdge.geometry, 0.2),
      closesEdgeIds: [...closingIds],
    };
    const changed: (MobileEntity | RoadBarrier)[] = [barrier];
    for (const [id, trip] of trips) {
      const entity = travelerOnTrip(id);
      if (entity.kind === "van" && closingIds.has(trip.section.edgeId)) {
        changed.push(stopAtClosure(entity, trip, now));
      }
    }
    return publishTraffic(changed, closures);
  }

  function moveTo(command: Extract<OrganizerCommand, { type: "moveTo" }>, now: number) {
    const entity = entities.get(command.entityId);
    if (entity?.kind !== "van" && entity?.kind !== "pedestrian") return rejected(404, "van_not_found");
    const graph = entity.kind === "van" ? roads : pedestrians;
    const target = graph.nodes.get(command.targetId);
    if (!target) return rejected(404, "target_not_found");

    const active = trips.get(entity.id);
    const currentEdge = active?.edges[0];
    const from = currentEdge
      ? (active?.waitingFor ? currentEdge.from : currentEdge.to)
      : travelerNodes.get(entity.id);
    const closures = entity.kind === "van" ? (engineers?.blocked() ?? blocked) : noRoadClosures;
    const route = from === undefined ? undefined : findRoute<NavigationEdge>(graph, from, target.id, closures);
    if (!route) return rejected(409, "route_unavailable");

    if (active && currentEdge && !active.waitingFor) {
      return publishTraffic([begin(entity, { ...active, edges: [currentEdge, ...route], target })]);
    }

    const [first, ...rest] = route;
    if (!first) return publishTraffic([arrive(entity, target, entity.heading, now)]);
    return publishTraffic([begin(entity, through([first, ...rest], target, now))]);
  }

  function setState(command: Extract<OrganizerCommand, { type: "setState" }>): WorldUpdate | Rejection {
    const entity = entities.get(command.entityId);
    if (entity?.kind !== "lamp") return rejected(404, "lamp_not_found");
    const lamp = { ...entity, lit: command.lit };
    entities.set(lamp.id, lamp);
    return { type: "entityChanged", worldId: content.worldId, revision: ++revision, entity: lamp };
  }

  function activateRoadEvent(eventId: string, now: number): WorldUpdate | Rejection {
    if (!engineers) return rejected(404, "event_not_found");
    const error = engineers.activateEvent(eventId, now);
    if (error) return rejected(error === "event_active" ? 409 : 404, error);
    return publishEngineers();
  }

  function resetEquipment(command: ResetEquipment): WorldUpdate | Rejection {
    const atm = atms.get(command.equipmentId);
    if (!atm) return rejected(404, "equipment_not_found");
    atm.reset(command.faultId);
    return publishEngineers();
  }

  return {
    snapshot(now: number, playerId?: string): WorldSnapshot {
      const view = engineers?.view(playerId);
      return {
        ...content, type: "snapshot", entities: [...entities.values()],
        closedEdges: [...closedEdges.values()], revision, serverTime: now,
        engineers: [], roadEvents: [], ...engineers?.publicState(), ...locationState(),
        self: view && playerDetails(view),
      };
    },

    communicationsPosition(playerId: string, now: number, inside: boolean) {
      const bank = inside && banks.find(({ id }) => engineers?.isAt(playerId, id));
      if (bank) return { location: bank.label };
      const pose = engineers?.position(playerId, now);
      return pose ? { pose } : undefined;
    },

    activateEngineer(id: string) {
      return engineers?.activate(id) ? publishEngineers() : undefined;
    },

    registerEngineer(id: string, label: string) {
      const base = pilot?.engineers.find((profile) => profile.id === id) ?? pilot?.engineers[0];
      if (!base || !engineers) throw new Error("Сценарий инженера не загружен");
      const profile = { ...base, id, label };
      if (!spares.has(id)) spares.set(id, profile.spareLinkModules);
      return engineers.activate(id, profile) ? publishEngineers() : undefined;
    },

    deactivateEngineer(id: string) {
      return engineers?.deactivate(id) ? publishEngineers() : undefined;
    },

    tripDetails(playerId: string) {
      return engineers?.tripDetails(playerId);
    },

    executePlayer(playerId: string, command: PlayerCommand, at: number) {
      if (!engineers) throw new Error("Сценарий инженера не загружен");
      const result = command.type === "action.request"
        ? (atms.get(command.equipmentId)?.execute(playerId, command) ?? { error: "equipment_not_found" })
        : command.type === "location.action" ? vehicles!.execute(playerId, command, engineers.isAt)
        : command.type === "item.select" ? selectItem(playerId, command.itemId)
        : { error: command.type === "inventory.collect" || command.type === "inventory.deliver"
          ? supplies!.execute(playerId, command)
          : engineers.command(playerId, command, at) };
      const error = "error" in result ? result.error : undefined;
      const changed = "changed" in result ? result.changed : !error;
      if (changed && command.type === "location.action" && command.action === "openGate") engineers.roadChanged(at);
      if (changed && command.type === "inventory.deliver" && selectedItems.get(playerId) === command.itemId &&
          !supplies!.view(playerId).quantity) selectedItems.delete(playerId);
      const change = changed ? publishEngineers() : undefined;
      const reply: PlayerCommandResult = {
        type: "commandResult", commandId: command.commandId, revision, ok: error === undefined, error,
        equipmentFeedback: "equipmentFeedback" in result ? result.equipmentFeedback : undefined,
        inventoryFeedback: error ? undefined : command.type === "inventory.collect" ? "collected"
          : command.type === "inventory.deliver" ? "delivered" : undefined,
      };
      return { reply, change };
    },

    execute(command: OrganizerCommand, now: number): { reply: Reply; change?: WorldUpdate; followup?: WorldUpdate } {
      const previous = results.get(command.commandId);
      if (previous) return { reply: previous };

      const result = command.type === "create" ? create(command, now)
        : command.type === "moveTo" ? moveTo(command, now)
        : command.type === "roadEvent.activate" ? activateRoadEvent(command.eventId, now)
        : command.type === "equipment.setFault" ? resetEquipment(command)
        : setState(command);

      if ("status" in result) {
        results.set(command.commandId, result);
        return { reply: result };
      }
      let followup: WorldUpdate | undefined;
      if (result.type === "trafficChanged" && result.closedEdges.length && engineers?.roadChanged(now)) {
        followup = publishEngineers();
      } else if (command.type === "roadEvent.activate") {
        const stopped: Van[] = [];
        const closed = engineers!.blocked();
        for (const [id, trip] of trips) {
          const entity = travelerOnTrip(id);
          if (entity.kind === "van" && closed.has(trip.section.edgeId)) stopped.push(stopAtClosure(entity, trip, now));
        }
        if (stopped.length) followup = publishTraffic(stopped);
      }
      const reply: Reply = { status: 200, body: { commandId: command.commandId, revision } };
      results.set(command.commandId, reply);
      return followup ? { reply, change: result, followup } : { reply, change: result };
    },

    nextTransitionAt(): number | undefined {
      let earliest = Math.min(engineers?.nextTransitionAt() ?? Infinity, nextAtmFaultAt ?? Infinity);
      for (const trip of trips.values()) earliest = Math.min(earliest, transitionAt(trip));
      return Number.isFinite(earliest) ? earliest : undefined;
    },

    advance(now: number): WorldUpdate[] {
      const changes: WorldUpdate[] = [];
      while (true) {
        let next: { id: string; trip: Trip; at: number } | undefined;
        for (const [id, trip] of trips) {
          const at = transitionAt(trip);
          if (at <= now && (!next || at < next.at)) next = { id, trip, at };
        }
        const engineeringDeadline = engineers?.nextTransitionAt() ?? Infinity;
        if (engineeringDeadline <= now && engineeringDeadline <= (next?.at ?? Infinity)) {
          engineers!.advance(engineeringDeadline);
          changes.push(publishEngineers());
          continue;
        }
        if (!next) break;
        const { id, trip, at } = next;
        const entity = travelerOnTrip(id);
        const [current, following, ...rest] = trip.edges;
        if (trip.waitingFor) {
          changes.push(publishTraffic([begin(entity, { ...trip, waitingFor: undefined })]));
        } else if (!following) {
          const heading = samplePolyline(current.geometry, 1).heading;
          changes.push(publishTraffic([arrive(entity, trip.target, heading, at)]));
        } else if (entity.kind === "van" && (engineers?.blocked() ?? blocked).has(following.id)) {
          travelerNodes.set(id, current.to);
          changes.push(publishTraffic([stopAtClosure(entity, trip, at)]));
        } else {
          changes.push(publishTraffic([begin(entity, through([following, ...rest], trip.target, at))]));
        }
      }
      if (liveGame && nextAtmFaultAt !== undefined && nextAtmFaultAt <= now) {
        nextAtmFaultAt = now + liveGame.atmFaultIntervalMs;
        const working = [...atms.values()].filter((atm) => atm.publicStatus().atmStatus === "working");
        if (working.length) {
          working[randomInt(working.length)].reset("fault-power-off");
          changes.push(publishEngineers());
        }
      }
      return changes;
    },
  };
}
