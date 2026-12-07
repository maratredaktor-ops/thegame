import { z } from "zod";
import { atmReportSchema, atmStatusSchema } from "./equipment";
import { supplyLocationSchema, supplyLocationViewSchema } from "./inventory";

export const bankBranchSchema = supplyLocationSchema.extend({
  address: z.string().min(1),
  atmStatus: atmStatusSchema,
  atmReport: atmReportSchema.optional(),
});

export const locationSchema = z.discriminatedUnion("kind", [
  bankBranchSchema.extend({ kind: z.literal("bank") }),
  supplyLocationViewSchema,
  supplyLocationSchema.extend({ kind: z.literal("parking"), gateOpen: z.boolean() }),
  supplyLocationSchema.extend({ kind: z.literal("fuel") }),
  supplyLocationSchema.extend({ kind: z.literal("wash") }),
]);

const id = z.string().min(1).max(100);

export const locationActionSchema = z.strictObject({
  type: z.literal("location.action"),
  commandId: z.uuid(),
  locationId: id,
  action: z.enum(["openGate", "refuel", "wash"]),
});

export const itemSelectSchema = z.strictObject({
  type: z.literal("item.select"),
  commandId: z.uuid(),
  itemId: id,
});

export const vehicleStatusSchema = z.object({
  fuel: z.number().int().min(0).max(100),
  dirty: z.boolean(),
});

export type Location = z.infer<typeof locationSchema>;
export type LocationAction = z.infer<typeof locationActionSchema>;
