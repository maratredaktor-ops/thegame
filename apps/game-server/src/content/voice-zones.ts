import { readFile } from "node:fs/promises";
import { z } from "zod";
import type { MapPoint } from "@sbs/contracts";

const zoneSchema = z.strictObject({
  id: z.string().min(1).max(100), x: z.number().nonnegative(), y: z.number().nonnegative(),
  width: z.number().positive(), depth: z.number().positive(),
});

export async function loadVoiceZones(size: { width: number; depth: number }, cityMap = false) {
  const file = new URL("../../../../content/pilot/scenarios/voice-zones.json", import.meta.url);
  const zones = z.array(zoneSchema).parse(JSON.parse(await readFile(file, "utf8")));
  if (cityMap) {
    const extraZones = new URL("../../../../content/pilot/city/voice-zones.json", import.meta.url);
    zones.push(...z.array(zoneSchema).parse(JSON.parse(await readFile(extraZones, "utf8"))));
  }
  if (new Set(zones.map(({ id }) => id)).size !== zones.length ||
      zones.some((zone, i) => zone.x + zone.width > size.width || zone.y + zone.depth > size.depth ||
        zones.slice(0, i).some((other) =>
          zone.x < other.x + other.width && other.x < zone.x + zone.width &&
          zone.y < other.y + other.depth && other.y < zone.y + zone.depth))) {
    throw new Error("Некорректные зоны слышимости");
  }
  return (pose: MapPoint) => zones.find((zone) =>
    zone.x <= pose.x && pose.x < zone.x + zone.width && zone.y <= pose.y && pose.y < zone.y + zone.depth)?.id;
}
