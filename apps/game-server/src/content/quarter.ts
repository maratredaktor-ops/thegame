import { readFile } from "node:fs/promises";
import { quarterSchema, worldId } from "@sbs/contracts";

export async function loadQuarter() {
  const path = new URL("../../../../content/pilot/world/winter-pilot.json", import.meta.url);
  const quarter = quarterSchema.parse(JSON.parse(await readFile(path, "utf8")));
  const { width, depth } = quarter.size;

  if (quarter.worldId !== worldId) {
    throw new Error("Идентификатор квартала не совпадает с маршрутом API");
  }

  for (const area of [...quarter.surfaces, ...quarter.laneMarkings]) {
    if (area.x + area.width > width || area.y + area.depth > depth) {
      throw new Error("Участок карты выходит за границы квартала");
    }
  }

  const ids = new Set<string>();
  for (const entity of quarter.entities) {
    if (ids.has(entity.id)) throw new Error("Повтор идентификатора: " + entity.id);
    ids.add(entity.id);

    if (entity.x > width || entity.y > depth) {
      throw new Error("Объект выходит за границы квартала: " + entity.id);
    }
    if (entity.kind === "building") {
      const right = entity.x + entity.width;
      const bottom = entity.y + entity.depth;
      if (right > width || bottom > depth ||
          entity.entrance.x < entity.x || entity.entrance.x > right ||
          entity.entrance.y < entity.y || entity.entrance.y > bottom + 1e-9) {
        throw new Error("Некорректный участок или вход здания: " + entity.id);
      }
    }
    if (entity.kind === "crossing") {
      const stripe = entity.crosswalk;
      if (stripe.x + stripe.width > width || stripe.y + stripe.depth > depth ||
          entity.sign.x > width || entity.sign.y > depth) {
        throw new Error("Знак или разметка перехода выходит за границы квартала");
      }
    }
  }
  return quarter;
}
