import { randomUUID } from "node:crypto";
import { samplePolyline } from "@sbs/contracts";
import type {
  EngineerMarker, EngineerView, MapPoint, PlayerCommand, RoadEvent, TravelSection,
} from "@sbs/contracts";
import type { EngineerPilot, EngineerProfile } from "../../content/engineer-trip";
import type { NavigationContent, NavigationEdge } from "../../content/navigation";
import { findRoute } from "./route";

type Pose = MapPoint & { heading: number };
type Leg = { id: string; to: string; geometry: MapPoint[]; baseDuration: number; remainingFraction: number; duration: number };
type ScheduledLeg = { leg: Leg; section: TravelSection };
type Offer = { id: string; legs: Leg[]; arrivesAt: number };
type Travel = EngineerView["travel"];

interface Engineer {
  profile: EngineerProfile;
  visible: boolean;
  pose: Pose;
  nodeId?: string;
  missionId?: string;
  status: Travel["status"];
  tripId?: string;
  destinationId?: string;
  schedule?: ScheduledLeg[];
  remaining?: Leg;
  offer?: Offer;
  reason?: string;
}

function asLeg(edge: NavigationEdge): Leg {
  const baseDuration = edge.durationSeconds * 1000;
  return { id: edge.id, to: edge.to, geometry: edge.geometry, baseDuration, remainingFraction: 1, duration: baseDuration };
}

function schedule(legs: Leg[], start: number) {
  return legs.map((leg): ScheduledLeg => {
    const section = { edgeId: leg.id, geometry: leg.geometry, startsAt: start, endsAt: start + leg.duration };
    start = section.endsAt;
    return { leg, section };
  });
}

function progress(section: TravelSection, at: number) {
  return Math.max(0, Math.min(1, (at - section.startsAt) / (section.endsAt - section.startsAt)));
}

function remainingPath(geometry: MapPoint[], fraction: number, position: MapPoint) {
  const lengths = geometry.slice(1).map((next, index) =>
    Math.hypot(next.x - geometry[index].x, next.y - geometry[index].y));
  let distance = lengths.reduce((sum, length) => sum + length, 0) * fraction;
  for (const [index, length] of lengths.entries()) {
    if (distance < length) return [position, ...geometry.slice(index + 1)];
    distance -= length;
  }
  return [position, geometry[geometry.length - 1]];
}

export interface EngineerArrival {
  playerId: string;
  tripId: string;
  locationId: string;
  at: number;
}

export function createEngineerTravel(
  pilot: EngineerPilot,
  roads: NavigationContent["roads"],
  permanentClosures: ReadonlySet<string>,
  onArrival?: (arrival: EngineerArrival) => void,
  closedGates: ReadonlySet<string> = new Set(),
) {
  const profiles = new Map(pilot.engineers.map((profile) => [profile.id, profile]));
  const engineers = new Map<string, Engineer>();
  const missionById = new Map(pilot.missions.map((mission) => [mission.id, mission]));
  const events = new Map<string, RoadEvent>();
  const destinations = new Set(pilot.locations.map(({ id }) => id));

  function eventAffects(event: RoadEvent, edgeId: string) {
    return event.edges.some(({ id }) => id === edgeId);
  }

  function blockingReason(edgeId: string) {
    if (closedGates.has(edgeId)) return "Шлагбаум закрыт";
    for (const event of events.values()) {
      if (event.effect === "blocked" && eventAffects(event, edgeId)) return event.reason;
    }
    return permanentClosures.has(edgeId) ? "Дорога перекрыта" : undefined;
  }

  function closedRoads() {
    const blocked = new Set([...permanentClosures, ...closedGates]);
    for (const event of events.values()) {
      if (event.effect === "blocked") for (const edge of event.edges) blocked.add(edge.id);
    }
    return blocked;
  }

  function extraSeconds(edgeId: string) {
    let extra = 0;
    for (const event of events.values()) {
      if (event.effect === "delayed" && eventAffects(event, edgeId)) extra += event.extraSeconds;
    }
    return extra;
  }

  function price(leg: Leg): Leg {
    const duration = Math.max(1, Math.round((leg.baseDuration + extraSeconds(leg.id) * 1000) * leg.remainingFraction));
    return duration === leg.duration ? leg : { ...leg, duration };
  }

  function findLegs(destinationId: string | undefined, from: string | undefined, first?: Leg) {
    if (first && blockingReason(first.id)) return undefined;
    const node = first?.to ?? from;
    if (node === undefined || !destinationId) return undefined;
    const route = findRoute(roads, node, destinationId, closedRoads(),
      (edge) => edge.durationSeconds + extraSeconds(edge.id));
    if (!route) return undefined;
    const legs = route.map((edge) => price(asLeg(edge)));
    if (first) legs.unshift(price(first));
    return legs;
  }

  function propose(legs: Leg[], at: number): Offer {
    return { id: randomUUID(), legs, arrivesAt: at + legs.reduce((total, leg) => total + leg.duration, 0) };
  }

  function prepareWaiting(engineer: Engineer, at: number) {
    const route = findLegs(engineer.destinationId, engineer.nodeId, engineer.remaining);
    engineer.offer = route?.length ? propose(route, at) : undefined;
  }

  function remainingLeg(engineer: Engineer, current: ScheduledLeg, at: number): Leg {
    const fraction = progress(current.section, at);
    engineer.pose = samplePolyline(current.section.geometry, fraction);
    return {
      ...current.leg,
      duration: current.section.endsAt - at,
      remainingFraction: current.leg.remainingFraction * (1 - fraction),
      geometry: remainingPath(current.section.geometry, fraction, { x: engineer.pose.x, y: engineer.pose.y }),
    };
  }

  function freeze(engineer: Engineer, current: ScheduledLeg, at: number, reason: string) {
    engineer.remaining = remainingLeg(engineer, current, at);
    engineer.nodeId = undefined;
    engineer.schedule = undefined;
    engineer.reason = reason;
    engineer.status = "waiting";
    prepareWaiting(engineer, at);
  }

  function refreshMoving(engineer: Engineer, at: number) {
    let [current, ...rest] = engineer.schedule!;
    const underway = current.section.endsAt > at;
    const reasonNow = blockingReason(current.leg.id);
    if (underway && reasonNow) {
      freeze(engineer, current, at, reasonNow);
      return true;
    }

    const tail = rest.map(({ leg }) => price(leg));
    const currentChanged = underway && price(current.leg) !== current.leg;
    const scheduleChanged = currentChanged || tail.some((leg, index) => leg !== rest[index].leg);
    if (scheduleChanged) {
      if (currentChanged) [current] = schedule([price(remainingLeg(engineer, current, at))], at);
      rest = schedule(tail, current.section.endsAt);
      engineer.schedule = [current, ...rest];
    }

    const ahead = rest.find((segment) => blockingReason(segment.leg.id));
    if (!ahead) {
      const changed = scheduleChanged || engineer.reason !== undefined || engineer.offer !== undefined;
      engineer.reason = undefined;
      engineer.offer = undefined;
      return changed;
    }

    engineer.reason = blockingReason(ahead.leg.id);
    const detour = findLegs(engineer.destinationId, current.leg.to);
    engineer.offer = detour ? propose(detour, current.section.endsAt) : undefined;
    return true;
  }

  function roadChanged(at: number) {
    let changed = false;
    for (const engineer of engineers.values()) {
      switch (engineer.status) {
        case "moving":
          changed = refreshMoving(engineer, at) || changed;
          break;
        case "ready": {
          const previous = engineer.offer?.legs ?? [];
          const route = findLegs(engineer.destinationId, engineer.nodeId);
          if (!route?.length || route.length !== previous.length ||
              route.some((leg, i) => leg.id !== previous[i].id || leg.duration !== previous[i].duration)) {
            engineer.offer = route?.length ? propose(route, at) : undefined;
            if (!engineer.offer) engineer.status = "idle";
            changed = true;
          }
          break;
        }
        case "waiting":
          prepareWaiting(engineer, at);
          changed = true;
          break;
      }
    }
    return changed;
  }

  function start(engineer: Engineer, legs: Leg[], at: number) {
    engineer.schedule = schedule(legs, at);
    engineer.pose = samplePolyline(legs[0].geometry, 0);
    engineer.status = "moving";
    engineer.nodeId = undefined;
    engineer.reason = undefined;
    engineer.offer = undefined;
    engineer.remaining = undefined;
  }

  function command(playerId: string, command: Exclude<PlayerCommand, { type: "action.request" | "inventory.collect" | "inventory.deliver" | "location.action" | "item.select" }>, at: number): string | undefined {
    const engineer = engineers.get(playerId);
    if (!engineer?.visible) return "player_not_present";

    switch (command.type) {
      case "mission.select":
        if (!engineer.profile.missionIds.includes(command.missionId)) return "mission_unavailable";
        engineer.missionId = command.missionId;
        return;

      case "destination.select": {
        if (engineer.status === "moving" || engineer.status === "waiting") return "trip_in_progress";
        if (!destinations.has(command.destinationId)) return "destination_unavailable";
        const route = findLegs(command.destinationId, engineer.nodeId);
        if (!route?.length) {
          const gate = pilot.locations.find((location) => location.id === engineer.nodeId && location.kind === "parking");
          return gate?.kind === "parking" && closedGates.has(gate.gateEdgeId) ? "gate_closed" : "route_unavailable";
        }
        engineer.destinationId = command.destinationId;
        engineer.offer = propose(route, at);
        engineer.status = "ready";
        engineer.reason = undefined;
        return;
      }

      case "route.confirm":
        if (engineer.status !== "ready") return "trip_not_ready";
        if (engineer.offer?.id !== command.routeId) return "route_offer_expired";
        if (engineer.offer.legs.some((leg) => blockingReason(leg.id))) return "route_unavailable";
        engineer.tripId = randomUUID();
        start(engineer, engineer.offer.legs, at);
        return;

      case "route.detour.confirm": {
        if ((engineer.status !== "moving" && engineer.status !== "waiting") ||
            engineer.offer?.id !== command.routeId) return "route_offer_expired";
        if (engineer.offer.legs.some((leg) => blockingReason(leg.id))) return "route_unavailable";
        if (engineer.status === "waiting") {
          start(engineer, engineer.offer.legs, at);
        } else {
          const current = engineer.schedule![0];
          engineer.schedule = [current, ...schedule(engineer.offer.legs, current.section.endsAt)];
          engineer.offer = undefined;
          engineer.reason = undefined;
        }
        return;
      }
    }
  }

  function view(engineer: Engineer): EngineerView {
    const { offer, schedule, status } = engineer;
    const mission = engineer.missionId ? missionById.get(engineer.missionId) : undefined;
    const route = schedule?.map(({ section }) => section);
    const delays = [...events.values()].filter((event) => event.effect === "delayed" &&
      route?.some(({ edgeId }) => eventAffects(event, edgeId)));
    return {
      playerId: engineer.profile.id,
      missions: engineer.profile.missionIds.map((id) => {
        const { title } = missionById.get(id)!;
        return { id, title };
      }),
      mission: mission && { ...mission, kit: mission.kit.map(({ label }) => label) },
      tools: mission?.kit,
      travel: {
        status,
        tripId: engineer.tripId,
        destinationId: engineer.destinationId,
        arrivesAt: engineer.reason ? undefined : schedule?.at(-1)?.section.endsAt,
        route,
        delay: delays.length ? delays.map(({ reason }) => reason).join(", ") : undefined,
        offer: offer && {
          id: offer.id, arrivesAt: offer.arrivesAt,
          geometry: offer.legs.flatMap((leg, index) => index ? leg.geometry.slice(1) : leg.geometry),
        },
        reason: engineer.reason,
      },
    };
  }

  return {
    activate(playerId: string, registration?: EngineerProfile) {
      const existing = engineers.get(playerId);
      if (existing) {
        const changed = !existing.visible || !!registration && existing.profile.label !== registration.label;
        if (registration) existing.profile = registration;
        existing.visible = true;
        return changed;
      }
      const profile = registration ?? profiles.get(playerId);
      if (!profile) return false;
      const { x, y } = roads.nodes.get(profile.spawnNodeId)!;
      engineers.set(playerId, {
        profile, visible: true, pose: { x, y, heading: Math.PI }, nodeId: profile.spawnNodeId, status: "idle",
      });
      return true;
    },

    deactivate(playerId: string) {
      const engineer = engineers.get(playerId);
      if (!engineer?.visible) return false;
      engineer.visible = false;
      return true;
    },

    command,
    roadChanged,
    blocked: closedRoads,

    activateEvent(eventId: string, at: number) {
      const definition = pilot.events.find((event) => event.id === eventId);
      if (!definition) return "event_not_found";
      if (events.has(eventId)) return "event_active";
      const state = {
        id: definition.id, reason: definition.reason,
        endsAt: at + definition.durationSeconds * 1000,
        edges: definition.edgeIds.map((id) => ({ id, geometry: roads.edges.get(id)!.geometry })),
      };
      events.set(eventId, definition.effect === "blocked" ? { ...state, effect: "blocked" }
        : { ...state, effect: "delayed", extraSeconds: definition.extraSeconds });
      roadChanged(at);
    },

    nextTransitionAt() {
      let earliest = Infinity;
      for (const event of events.values()) earliest = Math.min(earliest, event.endsAt);
      for (const engineer of engineers.values()) {
        const deadline = engineer.schedule?.[0].section.endsAt;
        if (deadline !== undefined) earliest = Math.min(earliest, deadline);
      }
      return earliest;
    },

    advance(at: number) {
      let expired = false;
      for (const event of events.values()) {
        if (event.endsAt > at) continue;
        events.delete(event.id);
        expired = true;
      }
      if (expired) roadChanged(at);

      for (const engineer of engineers.values()) {
        const [current, following, ...rest] = engineer.schedule ?? [];
        if (!current || current.section.endsAt > at) continue;
        engineer.pose = samplePolyline(current.section.geometry, 1);

        if (!following) {
          engineer.status = "arrived";
          engineer.nodeId = current.leg.to;
          engineer.schedule = undefined;
          engineer.offer = undefined;
          engineer.reason = undefined;
          if (engineer.tripId) onArrival?.({
            playerId: engineer.profile.id, tripId: engineer.tripId, locationId: current.leg.to, at,
          });
          continue;
        }
        const reason = blockingReason(following.leg.id);
        if (reason) {
          engineer.status = "waiting";
          engineer.nodeId = current.leg.to;
          engineer.schedule = undefined;
          engineer.reason = reason;
          prepareWaiting(engineer, at);
          continue;
        }

        engineer.schedule = [following, ...rest];
        refreshMoving(engineer, at);
      }
    },

    publicState() {
      const markers: EngineerMarker[] = [];
      for (const engineer of engineers.values()) {
        if (!engineer.visible) continue;
        markers.push({
          kind: "engineer", id: engineer.profile.id, label: engineer.profile.label, ...engineer.pose,
          travel: engineer.status === "moving"
            ? { status: "moving", section: engineer.schedule![0].section }
            : { status: engineer.status },
        });
      }
      return { engineers: markers, roadEvents: [...events.values()] };
    },

    privateState() {
      const views = new Map<string, EngineerView>();
      for (const engineer of engineers.values()) {
        if (engineer.visible) views.set(engineer.profile.id, view(engineer));
      }
      return views;
    },

    position(playerId: string, now: number) {
      const engineer = engineers.get(playerId);
      if (!engineer?.visible) return;
      const section = engineer.schedule?.[0]?.section;
      if (!section || engineer.status !== "moving") return engineer.pose;
      return samplePolyline(section.geometry, (now - section.startsAt) / (section.endsAt - section.startsAt));
    },

    tripDetails(playerId: string) {
      const engineer = engineers.get(playerId);
      return { tripId: engineer?.tripId, objectId: engineer?.destinationId };
    },

    isAt(playerId: string, locationId: string) {
      const engineer = engineers.get(playerId);
      return engineer?.visible && engineer.status === "arrived" && engineer.nodeId === locationId;
    },

    view(playerId: string | undefined) {
      const engineer = playerId ? engineers.get(playerId) : undefined;
      return engineer?.visible ? view(engineer) : undefined;
    },
  };
}
