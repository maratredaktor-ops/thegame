import { readFile } from "node:fs/promises";
import { bankBranchSchema, inventoryItemSchema, missionDetailSchema, pilotId, supplyLocationSchema } from "@sbs/contracts";
import { z } from "zod";
import type { NavigationContent } from "./navigation";

export const atmFaultSchema = z.enum(["fault-power-off", "fault-link-module"]);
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

const pilotSchema = z.object({
  bank: bankBranchSchema.omit({ atmStatus: true }),
  atm: z.object({
    id: pilotId,
    branchId: pilotId,
    symptom: z.string().min(1),
    initialFault: atmFaultSchema,
  }),
  supplies: z.strictObject({
    warehouse: supplyLocationSchema,
    office: supplyLocationSchema,
    item: inventoryItemSchema,
    initialStock: z.number().int().positive(),
  }),
  missions: z.array(missionDetailSchema),
  engineers: z.array(engineerSchema),
  events: z.array(z.object({
    id: pilotId, reason: z.string().min(1), edgeIds: z.array(pilotId).min(1),
    durationSeconds: z.number().int().positive(),
  })),
});

export type EngineerProfile = z.infer<typeof engineerSchema>;
export type EngineerPilot = z.infer<typeof pilotSchema>;

export async function loadEngineerPilot(navigation: NavigationContent): Promise<EngineerPilot> {
  const file = new URL("../../../../content/pilot/scenarios/engineer-trip.json", import.meta.url);
  const pilot = pilotSchema.parse(JSON.parse(await readFile(file, "utf8")));
  const { roads } = navigation;
  const idsUnique = (records: { id: string }[]) => new Set(records.map(({ id }) => id)).size === records.length;
  const locations = [pilot.bank, pilot.supplies.warehouse, pilot.supplies.office];
  if (pilot.atm.branchId !== pilot.bank.id || !idsUnique(locations) ||
      new Set(locations.map(({ mapEntityId }) => mapEntityId)).size !== locations.length ||
      locations.some(({ id }) => !roads.nodes.has(id)) || !idsUnique(pilot.missions) || !idsUnique(pilot.engineers) ||
      !idsUnique(pilot.events) ||
      pilot.engineers.some((profile) => !roads.nodes.has(profile.spawnNodeId) ||
        profile.missionIds.some((id) => !pilot.missions.some((mission) => mission.id === id))) ||
      pilot.events.some((event) => event.edgeIds.some((id) => !roads.edges.get(id)?.closable))) {
    throw new Error("Некорректные данные поездки инженера");
  }
  return pilot;
}
