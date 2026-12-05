import { z } from "zod";

export const journalPath = "/api/v1/organizer/journal";

export const journalQuerySchema = z.object({ sessionId: z.uuid().optional() });

const activitySchema = z.enum([
  "session.signedIn", "session.connected", "session.disconnected", "session.reconnected",
  "travel.started", "travel.rerouted", "travel.arrived",
  "action.attempted", "action.applied", "action.completed", "action.rejected",
  "inventory.collected", "inventory.delivered", "equipment.restored",
  "call.connected", "call.finished",
]);

export const journalEntrySchema = z.strictObject({
  id: z.number().int().positive(),
  at: z.number().int().nonnegative(),
  sessionId: z.uuid(),
  playerId: z.string().min(1).max(100),
  type: activitySchema,
  result: z.string().min(1),
  objectId: z.string().min(1).max(100).optional(),
  tripId: z.uuid().optional(),
  commandId: z.uuid().optional(),
  action: z.string().min(1).optional(),
  revision: z.number().int().nonnegative().optional(),
});
export const journalResponseSchema = z.object({ events: z.array(journalEntrySchema) });
export type JournalEntry = z.infer<typeof journalEntrySchema>;
