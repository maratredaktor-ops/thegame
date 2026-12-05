import { z } from "zod";

const id = z.string().min(1).max(100);
const quantity = z.number().int().nonnegative();

export const inventoryItemSchema = z.strictObject({
  id,
  label: z.string().min(1),
});
export const supplyLocationSchema = z.strictObject({
  id,
  mapEntityId: id,
  label: z.string().min(1),
});
export const supplyLocationViewSchema = supplyLocationSchema.extend({
  kind: z.enum(["warehouse", "office"]),
  quantity,
});
export const cargoSchema = inventoryItemSchema.extend({ quantity });

const inventoryTarget = z.strictObject({ commandId: z.uuid(), locationId: id, itemId: id });
export const inventoryCollectSchema = inventoryTarget.extend({ type: z.literal("inventory.collect") });
export const inventoryDeliverSchema = inventoryTarget.extend({ type: z.literal("inventory.deliver") });

export type InventoryCommand = z.infer<typeof inventoryCollectSchema | typeof inventoryDeliverSchema>;
export type SupplyLocation = z.infer<typeof supplyLocationViewSchema>;
