import { z } from "zod";

export const equipmentPath = "/api/v1/worlds/winter-pilot/equipment";

export const atmStatusSchema = z.enum(["out_of_service", "working"]);
export const atmReportSchema = z.enum(["cash_empty", "receipts_empty", "offline"]);

export const atmActionSchema = z.enum([
  "checkPower", "checkAntenna", "restorePower", "replaceLinkModule", "runSelfTest",
]);

const version = z.number().int().nonnegative();

export const atmPanelSchema = z.object({
  id: z.string().min(1),
  version,
  symptom: z.string().min(1),
  spareModules: z.number().int().nonnegative(),
});

export const equipmentActionSchema = z.strictObject({
  type: z.literal("action.request"),
  commandId: z.uuid(),
  equipmentId: z.string().min(1).max(100),
  action: atmActionSchema,
  version,
});

export const equipmentFeedbackSchema = z.object({
  version,
  message: z.string().min(1),
});

export type AtmAction = z.infer<typeof atmActionSchema>;
export type AtmPanel = z.infer<typeof atmPanelSchema>;
export type AtmStatus = z.infer<typeof atmStatusSchema>;
export type AtmReport = z.infer<typeof atmReportSchema>;
export type EquipmentAction = z.infer<typeof equipmentActionSchema>;
export type EquipmentFeedback = z.infer<typeof equipmentFeedbackSchema>;
