import { z } from "zod";
import { cargoSchema, inventoryCollectSchema, inventoryDeliverSchema, inventoryItemSchema } from "./inventory";
import { atmPanelSchema, equipmentActionSchema, equipmentFeedbackSchema } from "./equipment";

import { itemSelectSchema, locationActionSchema, vehicleStatusSchema } from "./locations";

export const pilotId = z.string().min(1).max(100);
export const mapPointSchema = z.object({ x: z.number().nonnegative(), y: z.number().nonnegative() });
export const sectionSchema = z.object({
  edgeId: pilotId,
  geometry: z.array(mapPointSchema).min(2),
  startsAt: z.number().int(),
  endsAt: z.number().int(),
}).refine((section) => section.endsAt > section.startsAt);

export const accessSessionPath = "/api/v1/session";
export const playerSessionPath = "/api/v1/player/session";
export const gameEntryPath = "/api/v1/player/entry";
export const invitationsPath = "/api/v1/organizer/invitations";
export const roadEventsPath = "/api/v1/worlds/winter-pilot/road-events";

export const invitationIssueSchema = z.strictObject({ playerId: pilotId });
export const invitationRedeemSchema = z.strictObject({ code: z.string().min(1).max(256) });
export const gameEntrySchema = z.strictObject({
  name: z.string().trim().min(1).max(128),
  city: z.string().trim().max(128),
});
export type EngineerIdentity = z.infer<typeof gameEntrySchema>;
export const roadEventCommandSchema = z.strictObject({
  type: z.literal("roadEvent.activate"),
  commandId: pilotId,
  eventId: pilotId,
});

const commandId = z.uuid();
export const playerCommandSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("mission.select"), commandId, missionId: pilotId }),
  z.strictObject({ type: z.literal("destination.select"), commandId, destinationId: pilotId }),
  z.strictObject({ type: z.literal("route.confirm"), commandId, routeId: pilotId }),
  z.strictObject({ type: z.literal("route.detour.confirm"), commandId, routeId: pilotId }),
  equipmentActionSchema,
  inventoryCollectSchema,
  inventoryDeliverSchema,
  locationActionSchema,
  itemSelectSchema,
]);

export const playerCommandResultSchema = z.object({
  type: z.literal("commandResult"),
  commandId,
  revision: z.number().int().nonnegative(),
  ok: z.boolean(),
  error: z.string().optional(),
  equipmentFeedback: equipmentFeedbackSchema.optional(),
  inventoryFeedback: z.enum(["collected", "delivered"]).optional(),
});

const status = z.enum(["idle", "ready", "moving", "waiting", "arrived"]);
const publicTravelSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("idle") }),
  z.object({ status: z.literal("ready") }),
  z.object({ status: z.literal("moving"), section: sectionSchema }),
  z.object({ status: z.literal("waiting") }),
  z.object({ status: z.literal("arrived") }),
]);

export const engineerMarkerSchema = mapPointSchema.extend({
  kind: z.literal("engineer"),
  id: pilotId,
  label: z.string().min(1),
  heading: z.number(),
  travel: publicTravelSchema,
});

export const missionDetailSchema = z.object({
  id: pilotId,
  title: z.string().min(1),
  symptom: z.string().min(1),
  kit: z.array(z.string().min(1)),
});

const roadEventBase = z.object({
  id: pilotId,
  reason: z.string().min(1),
  endsAt: z.number().int(),
  edges: z.array(z.object({ id: pilotId, geometry: z.array(mapPointSchema).min(2) })).min(1),
});

export const roadEventSchema = z.discriminatedUnion("effect", [
  roadEventBase.extend({ effect: z.literal("blocked") }),
  roadEventBase.extend({ effect: z.literal("delayed"), extraSeconds: z.number().int().positive() }),
]);

export const routeOfferSchema = z.object({
  id: pilotId,
  arrivesAt: z.number().int(),
  geometry: z.array(mapPointSchema),
});

export const engineerViewSchema = z.object({
  playerId: pilotId,
  atm: atmPanelSchema.optional(),
  cargo: cargoSchema.optional(),
  vehicle: vehicleStatusSchema.optional(),
  tools: z.array(inventoryItemSchema).optional(),
  selectedItem: inventoryItemSchema.optional(),
  missions: z.array(missionDetailSchema.pick({ id: true, title: true })),
  mission: missionDetailSchema.optional(),
  travel: z.object({
    status,
    tripId: pilotId.optional(),
    destinationId: pilotId.optional(),
    arrivesAt: z.number().int().optional(),
    route: z.array(sectionSchema).optional(),
    offer: routeOfferSchema.optional(),
    reason: z.string().optional(),
    delay: z.string().optional(),
  }),
});

export type PlayerCommand = z.infer<typeof playerCommandSchema>;
export type PlayerCommandResult = z.infer<typeof playerCommandResultSchema>;
export type EngineerMarker = z.infer<typeof engineerMarkerSchema>;
export type EngineerView = z.infer<typeof engineerViewSchema>;
export type RoadEvent = z.infer<typeof roadEventSchema>;
export type RouteOffer = z.infer<typeof routeOfferSchema>;
export type TravelSection = z.infer<typeof sectionSchema>;
