import { readFile } from "node:fs/promises";
import { mapPointSchema, pilotId } from "@sbs/contracts";
import { z } from "zod";

const participant = mapPointSchema.extend({
  id: pilotId,
  label: z.string().min(1),
});
const participants = z.array(participant).length(7);

export type PilotParticipant = z.infer<typeof participant>;

export async function loadPilotParticipants() {
  const file = new URL("../../../../content/pilot/scenarios/acceptance-073.json", import.meta.url);
  return participants.parse(JSON.parse(await readFile(file, "utf8")));
}

export function participantSpawn(id: string) {
  return `spawn-${id}`;
}
