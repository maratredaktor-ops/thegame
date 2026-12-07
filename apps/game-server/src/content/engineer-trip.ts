import { readFile } from "node:fs/promises";
import {
  bankBranchSchema, inventoryItemSchema, missionDetailSchema, pilotId, supplyLocationSchema, vehicleStatusSchema,
} from "@sbs/contracts";
import { z } from "zod";
import type { NavigationContent } from "./navigation";
import { participantSpawn } from "./pilot-participants";
import type { PilotParticipant } from "./pilot-participants";

export const atmFaultSchema = z.enum([
  "fault-power-off", "fault-link-module", "fault-cash-empty", "fault-receipts-empty",
]);
export type AtmFault = z.infer<typeof atmFaultSchema>;

export const resetEquipmentSchema = z.strictObject({
  type: z.literal("equipment.setFault"),
  commandId: pilotId,
  equipmentId: pilotId,
  faultId: atmFaultSchema,
});
export type ResetEquipment = z.infer<typeof resetEquipmentSchema>;

const engineerSchema = z.object({
  id: pilotId, label: z.string().min(1), spawnNodeId: pilotId, missionIds: z.array(pilotId),
  spareLinkModules: z.number().int().nonnegative(),
});

const bankSchema = bankBranchSchema.omit({ atmStatus: true, atmReport: true }).extend({
  kind: z.literal("bank"),
  atm: z.strictObject({ id: pilotId, symptom: z.string().min(1), initialFault: atmFaultSchema.optional() }),
});

const locationDefinition = z.discriminatedUnion("kind", [
  bankSchema,
  supplyLocationSchema.extend({ kind: z.literal("warehouse") }),
  supplyLocationSchema.extend({ kind: z.literal("office") }),
  supplyLocationSchema.extend({ kind: z.literal("parking"), gateEdgeId: pilotId }),
  supplyLocationSchema.extend({ kind: z.literal("fuel") }),
  supplyLocationSchema.extend({ kind: z.literal("wash") }),
]);

const eventBase = z.object({
  id: pilotId, reason: z.string().min(1), edgeIds: z.array(pilotId).min(1),
  durationSeconds: z.number().int().positive(),
});

const pilotSchema = z.object({
  locations: z.array(locationDefinition),
  vehicle: vehicleStatusSchema,
  supplies: z.strictObject({
    item: inventoryItemSchema,
    initialStock: z.number().int().positive(),
  }),
  missions: z.array(missionDetailSchema.extend({ kit: z.array(inventoryItemSchema) })),
  engineers: z.array(engineerSchema),
  events: z.array(z.discriminatedUnion("effect", [
    eventBase.extend({ effect: z.literal("blocked") }),
    eventBase.extend({ effect: z.literal("delayed"), extraSeconds: z.number().int().positive() }),
  ])),
});

export type EngineerProfile = z.infer<typeof engineerSchema>;
export type EngineerPilot = z.infer<typeof pilotSchema>;
export type BankDefinition = z.infer<typeof bankSchema>;
export type LocationDefinition = z.infer<typeof locationDefinition>;

export async function loadEngineerPilot(navigation: NavigationContent, participants: PilotParticipant[] = [], cityMap = false): Promise<EngineerPilot> {
  const file = new URL("../../../../content/pilot/scenarios/engineer-trip.json", import.meta.url);
  const pilot = pilotSchema.parse(JSON.parse(await readFile(file, "utf8")));
  if (cityMap) {
    const extraLocations = new URL("../../../../content/pilot/city/locations.json", import.meta.url);
    pilot.locations.push(...z.array(locationDefinition).parse(JSON.parse(await readFile(extraLocations, "utf8"))));
  }
  pilot.engineers.push(...participants.map(({ id, label }) => ({
    id, label, spawnNodeId: participantSpawn(id), missionIds: [], spareLinkModules: 0,
  })));
  const { roads } = navigation;
  const { locations } = pilot;
  const idsUnique = (records: { id: string }[]) => new Set(records.map(({ id }) => id)).size === records.length;
  const banks = locations.filter((location) => location.kind === "bank");
  const parking = locations.filter((location) => location.kind === "parking");
  const spawnPositions = pilot.engineers.map(({ spawnNodeId }) => roads.nodes.get(spawnNodeId));
  if (!banks.length || !idsUnique(banks.map(({ atm }) => atm)) || !idsUnique(locations) ||
      new Set(locations.map(({ mapEntityId }) => mapEntityId)).size !== locations.length ||
      locations.filter(({ kind }) => kind === "warehouse").length !== 1 ||
      !locations.some(({ kind }) => kind === "office") ||
      locations.some(({ id }) => !roads.nodes.has(id)) ||
      parking.some(({ id, gateEdgeId }) => roads.edges.get(gateEdgeId)?.from !== id) ||
      !idsUnique(pilot.missions) || !idsUnique(pilot.engineers) || !idsUnique(pilot.events) ||
      new Set(spawnPositions.map((node) => node && `${node.x},${node.y}`)).size !== spawnPositions.length ||
      pilot.engineers.some((profile) => !roads.nodes.has(profile.spawnNodeId) ||
        profile.missionIds.some((id) => !pilot.missions.some((mission) => mission.id === id))) ||
      pilot.events.some((event) => new Set(event.edgeIds).size !== event.edgeIds.length ||
        event.edgeIds.some((id) => !roads.edges.get(id)?.closable))) {
    throw new Error("Некорректные данные поездки инженера");
  }
  return pilot;
}
