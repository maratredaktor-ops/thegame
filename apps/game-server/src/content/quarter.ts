import { readFile } from "node:fs/promises";
import { quarterSchema, worldId } from "@sbs/contracts";

const cityMapSchema = quarterSchema.omit({ worldId: true });

export async function loadQuarter(cityMap = false) {
  const path = new URL("../../../../content/pilot/world/winter-pilot.json", import.meta.url);
  const quarter = quarterSchema.parse(JSON.parse(await readFile(path, "utf8")));
  if (cityMap) {
    const file = new URL("../../../../content/pilot/city/map.json", import.meta.url);
    const city = cityMapSchema.parse(JSON.parse(await readFile(file, "utf8")));
    quarter.name = city.name;
    quarter.mapArt = city.mapArt;
    quarter.waterfront = city.waterfront;
    quarter.size = city.size;
    quarter.surfaces = [
      ...city.surfaces.filter(({ kind }) => kind === "walkway"),
      ...quarter.surfaces,
      ...city.surfaces.filter(({ kind }) => kind !== "walkway"),
    ];
    quarter.laneMarkings.push(...city.laneMarkings);
    quarter.entities.push(...city.entities);
  }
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
