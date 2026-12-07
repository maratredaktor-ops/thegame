import { z } from "zod";

const id = z.string().min(1).max(100);
const commandId = z.uuid();
const peer = { peerId: id };
const call = { callId: id };
const text = z.string().trim().min(1).max(500);

export const voiceGrantPath = "/api/v1/player/voice";
export const reportsPath = "/api/v1/organizer/reports";
export const communicationsSubscribeSchema = z.strictObject({ type: z.literal("comms.subscribe") });
export const voiceGrantRequestSchema = z.strictObject({ room: id });
export const voiceGrantSchema = z.object({ url: z.string().min(1), token: z.string().min(1) });
export const reportReasonSchema = z.enum(["abuse", "disruption", "other"]);
const command = z.strictObject({ commandId });

export const communicationCommandSchema = z.discriminatedUnion("type", [
  command.extend({ type: z.literal("chat.direct"), ...peer, text }),
  command.extend({ type: z.literal("chat.local"), text }),
  command.extend({ type: z.literal("call.start"), ...peer }),
  command.extend({ type: z.literal("call.accept"), ...call }),
  command.extend({ type: z.literal("call.decline"), ...call }),
  command.extend({ type: z.literal("call.end"), ...call }),
  command.extend({ type: z.literal("call.ready"), ...call }),
  command.extend({ type: z.literal("call.failed"), ...call, reason: z.enum(["microphone", "audio"]) }),
  command.extend({ type: z.literal("voice.listen"), enabled: z.boolean() }),
  command.extend({ type: z.literal("voice.location"), inside: z.boolean() }),
  command.extend({ type: z.literal("voice.mute"), ...peer, muted: z.boolean() }),
  command.extend({ type: z.literal("comms.report"), ...peer, reason: reportReasonSchema }),
]);

const chatMessageSchema = z.object({
  id, from: id, peerId: id.optional(), zone: id.optional(), text, sentAt: z.number(),
});
const callViewSchema = z.object({
  id, ...peer,
  status: z.enum(["incoming", "outgoing", "connecting", "active", "ended"]),
  reason: z.enum(["declined", "cancelled", "timeout", "ended", "disconnected", "microphone", "audio"]).optional(),
});

export const communicationsStateSchema = z.object({
  type: z.literal("comms.state"),
  sequence: z.number().int().nonnegative(),
  messages: z.array(chatMessageSchema),
  muted: z.array(id),
  zone: id.optional(),
  listening: z.boolean(),
  audioConfigured: z.boolean(),
  call: callViewSchema.optional(),
  voice: z.object({ room: id, mode: z.enum(["local", "direct"]) }).optional(),
});

export const communicationResultSchema = z.object({
  type: z.literal("comms.result"), commandId, ok: z.boolean(), error: z.string().optional(),
});

export type CommunicationCommand = z.infer<typeof communicationCommandSchema>;
export type CommunicationResult = z.infer<typeof communicationResultSchema>;
export type CommunicationsState = z.infer<typeof communicationsStateSchema>;
export type ChatMessage = z.infer<typeof chatMessageSchema>;
export type ReportReason = z.infer<typeof reportReasonSchema>;
