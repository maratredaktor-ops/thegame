import { z } from "zod";
import { bankBranchSchema, locationSchema } from "./locations";
import { supplyLocationViewSchema } from "./inventory";
import {
  engineerMarkerSchema, engineerViewSchema, mapPointSchema, pilotId,
  roadEventCommandSchema, roadEventSchema, sectionSchema,
} from "./engineer";

export * from "./engineer";
export * from "./equipment";
export * from "./locations";

export { samplePolyline } from "./geometry";
export type { MapPoint } from "./geometry";
export { signalPhaseAt } from "./signal";

const id = pilotId;
const footprint = mapPointSchema.extend({
  width: z.number().positive(),
  depth: z.number().positive(),
});
const placedEntity = mapPointSchema.extend({ id, label: z.string().min(1) });
const geometry = z.array(mapPointSchema).min(2);
const timestamp = z.number().int();

const destination = z.object({ targetId: id, targetLabel: z.string().min(1) });
const travelStateSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("idle") }),
  destination.extend({ status: z.literal("moving"), section: sectionSchema }),
  destination.extend({
    status: z.literal("waiting"),
    reason: z.enum(["closure", "signal"]),
    signalId: id.optional(),
    resumeAt: timestamp.optional(),
  }).refine((state) => state.reason === "closure"
    ? state.signalId === undefined && state.resumeAt === undefined
    : state.signalId !== undefined && state.resumeAt !== undefined),
  destination.extend({ status: z.literal("arrived") }),
]);

const mobileSchema = placedEntity.extend({
  heading: z.number(),
  travel: travelStateSchema,
});

const vanSchema = mobileSchema.extend({ kind: z.literal("van") });

const pedestrianSchema = mobileSchema.extend({
  kind: z.literal("pedestrian"),
  gesture: z.object({
    kind: z.literal("wave"),
    startsAt: timestamp,
    endsAt: timestamp,
  }).refine((gesture) => gesture.endsAt > gesture.startsAt).optional(),
});

export const pedestrianSignalSchema = placedEntity.extend({
  kind: z.literal("signal"),
  startsAt: timestamp,
  phases: z.array(z.object({
    durationSeconds: z.number().int().positive(),
    allowPedestrians: z.boolean(),
  })).min(2),
});

const barrierSchema = placedEntity.extend({
  kind: z.literal("barrier"),
  heading: z.number(),
  closesEdgeIds: z.array(id).min(1),
});

export const worldEntitySchema = z.discriminatedUnion("kind", [
  placedEntity.extend({
    kind: z.literal("building"),
    style: z.enum(["bank", "house", "kiosk"]),
    width: z.number().positive(),
    depth: z.number().positive(),
    entrance: mapPointSchema,
  }),
  placedEntity.extend({
    kind: z.literal("crossing"),
    crosswalk: footprint,
    sign: mapPointSchema,
  }),
  placedEntity.extend({ kind: z.literal("tree") }),
  placedEntity.extend({ kind: z.literal("lamp"), lit: z.boolean() }),
  vanSchema,
  pedestrianSchema,
  pedestrianSignalSchema,
  barrierSchema,
  placedEntity.extend({ kind: z.literal("gate"), heading: z.number() }),
]);

export const quarterSchema = z.object({
  worldId: id,
  name: z.string().min(1),
  mapArt: z.literal("bank-crossing").optional(),
  waterfront: z.object({
    promenadeDepth: z.number().positive(),
    riverDepth: z.number().positive(),
  }).optional(),
  size: z.object({ width: z.number().positive(), depth: z.number().positive() }),
  surfaces: z.array(footprint.extend({
    kind: z.enum(["walkway", "road", "square"]),
  })),
  laneMarkings: z.array(footprint),
  entities: z.array(worldEntitySchema),
});

export const sessionPath = "/api/v1/organizer/session";
export const adminSessionPath = "/api/v1/admin/session";
export const worldId = "winter-pilot";
export const worldStreamPath = "/api/v1/worlds/winter-pilot/stream";

export const sessionRequestSchema = z.strictObject({
  key: z.string().min(1).max(1024),
});

export const adminCredentialsSchema = z.strictObject({
  login: z.string().trim().min(1).max(128),
  password: z.string().min(1).max(1024),
});

export const createEntitySchema = z.strictObject({
  commandId: id,
  type: z.literal("create"),
  entityId: id,
  catalogId: id,
  spawnTargetId: id,
  closesEdgeIds: z.array(id).min(1).optional(),
});

const setStateSchema = z.strictObject({
  commandId: id,
  type: z.literal("setState"),
  lit: z.boolean(),
});

const moveToSchema = z.strictObject({
  commandId: id,
  type: z.literal("moveTo"),
  targetId: id,
});

export const entityCommandSchema = z.discriminatedUnion("type", [setStateSchema, moveToSchema]);

const revision = z.number().int().nonnegative();
export const commandResultSchema = z.object({ commandId: id, revision });

const closedEdgeSchema = z.object({ id, geometry, effect: z.literal("blocked") });

export const worldSnapshotSchema = quarterSchema.extend({
  type: z.literal("snapshot"),
  revision,
  serverTime: timestamp,
  closedEdges: z.array(closedEdgeSchema).default([]),
  engineers: z.array(engineerMarkerSchema).default([]),
  roadEvents: z.array(roadEventSchema).default([]),
  bank: bankBranchSchema.optional(),
  supplyLocations: z.array(supplyLocationViewSchema).optional(),
  locations: z.array(locationSchema).optional(),
  self: engineerViewSchema.optional(),
});

const change = z.object({ worldId: id, revision });
const entityChangedSchema = change.extend({
  type: z.literal("entityChanged"),
  entity: worldEntitySchema,
});

const trafficChangedSchema = change.extend({
  type: z.literal("trafficChanged"),
  entities: z.array(z.union([vanSchema, pedestrianSchema, barrierSchema])).min(1),
  closedEdges: z.array(closedEdgeSchema),
});

const engineersChangedSchema = change.extend({
  type: z.literal("engineersChanged"),
  engineers: z.array(engineerMarkerSchema),
  roadEvents: z.array(roadEventSchema),
  bank: bankBranchSchema.optional(),
  supplyLocations: z.array(supplyLocationViewSchema).optional(),
  locations: z.array(locationSchema).optional(),
  self: engineerViewSchema.optional(),
});

export const worldMessageSchema = z.discriminatedUnion("type", [
  worldSnapshotSchema,
  entityChangedSchema,
  trafficChangedSchema,
  engineersChangedSchema,
]);

export const snapshotRequestSchema = z.strictObject({
  type: z.literal("requestSnapshot"),
});

export type Quarter = z.infer<typeof quarterSchema>;
export type WorldEntity = z.infer<typeof worldEntitySchema>;
export type WorldSnapshot = z.infer<typeof worldSnapshotSchema>;
export type WorldChange = Exclude<z.infer<typeof worldMessageSchema>, WorldSnapshot>;
export type CreateEntity = z.infer<typeof createEntitySchema>;
export type EntityCommand = z.infer<typeof entityCommandSchema>;
export type CommandResult = z.infer<typeof commandResultSchema>;
export type Van = z.infer<typeof vanSchema>;
export type RoadBarrier = z.infer<typeof barrierSchema>;
export type ClosedEdge = z.infer<typeof closedEdgeSchema>;

export type Pedestrian = z.infer<typeof pedestrianSchema>;
export type PedestrianSignal = z.infer<typeof pedestrianSignalSchema>;
export type MobileEntity = Van | Pedestrian;

export type ActivateRoadEvent = z.infer<typeof roadEventCommandSchema>;

export * from "./communications";

export * from "./inventory";
export * from "./journal";
