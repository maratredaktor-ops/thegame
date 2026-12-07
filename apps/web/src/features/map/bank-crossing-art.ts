import Phaser from "phaser";
import type { WorldSnapshot } from "@sbs/contracts";
import { corners } from "./map-geometry";
import type { Footprint, Point } from "./map-geometry";

const groundSource = "bank-crossing-ground-source";
const bankSource = "bank-crossing-bank-source";
export const spruceTexture = "bank-crossing-spruce";
const assets = {
  [groundSource]: new URL("./assets/bank-crossing/ground.webp", import.meta.url).href,
  [bankSource]: new URL("./assets/bank-crossing/bank.webp", import.meta.url).href,
  [spruceTexture]: new URL("./assets/bank-crossing/spruce.webp", import.meta.url).href,
};

const patch = { x: 0.4, y: 0.2, width: 10.85, depth: 8.15 };
const groundTexture = "bank-crossing-ground";
const bankTexture = "bank-crossing-building";

export const texturedBankId = "bank-01";
export const texturedSpruceId = "tree-01";

export function loadBankCrossing(scene: Phaser.Scene) {
  for (const [key, url] of Object.entries(assets)) scene.load.image(key, url);
}

function bounds(points: Point[]) {
  const left = Math.floor(Math.min(...points.map(({ x }) => x)));
  const top = Math.floor(Math.min(...points.map(({ y }) => y)));
  return {
    x: left,
    y: top,
    width: Math.ceil(Math.max(...points.map(({ x }) => x))) - left,
    height: Math.ceil(Math.max(...points.map(({ y }) => y))) - top,
  };
}

function pattern(context: CanvasRenderingContext2D, source: CanvasImageSource, x: number, y: number, units: number) {
  const size = 384;
  const tile = document.createElement("canvas");
  tile.width = size;
  tile.height = size;
  tile.getContext("2d")?.drawImage(source, x, y, size, size, 0, 0, size, size);
  const fill = context.createPattern(tile, "repeat");
  fill?.setTransform(new DOMMatrix().scale(units / size));
  return fill;
}

function fill(context: CanvasRenderingContext2D, area: Footprint, style: CanvasPattern | string | null) {
  if (!style) return;
  context.fillStyle = style;
  context.fillRect(area.x, area.y, area.width, area.depth);
}

function fadeEdge(context: CanvasRenderingContext2D, gradient: CanvasGradient, span: number) {
  const edge = 0.65 / span;
  gradient.addColorStop(0, "transparent");
  gradient.addColorStop(edge, "black");
  gradient.addColorStop(1 - edge, "black");
  gradient.addColorStop(1, "transparent");
  context.fillStyle = gradient;
  context.fillRect(patch.x, patch.y, patch.width, patch.depth);
}

function drawGround(scene: Phaser.Scene, surfaces: WorldSnapshot["surfaces"]) {
  const source = scene.textures.get(groundSource).getSourceImage();
  if (!(source instanceof HTMLImageElement)) return;
  const area = bounds(corners(patch));
  const texture = scene.textures.createCanvas(groundTexture, area.width, area.height);
  if (!texture) return;
  const context = texture.getContext();
  const treatments = {
    road: pattern(context, source, 0, 0, 2.6),
    walkway: pattern(context, source, 0, 384, 1.65),
    square: pattern(context, source, 0, 384, 1.65),
  };

  context.save();
  context.setTransform(64, 32, -64, 32, -area.x, -area.y);
  context.beginPath();
  context.rect(patch.x, patch.y, patch.width, patch.depth);
  context.clip();
  fill(context, patch, pattern(context, source, 384, 0, 3.2));

  for (const surface of surfaces) {
    fill(context, surface, treatments[surface.kind]);
  }

  context.globalCompositeOperation = "destination-in";
  fadeEdge(context, context.createLinearGradient(patch.x, 0, patch.x + patch.width, 0), patch.width);
  fadeEdge(context, context.createLinearGradient(0, patch.y, 0, patch.y + patch.depth), patch.depth);
  context.restore();
  texture.refresh();
  scene.add.image(area.x, area.y, groundTexture).setOrigin(0).setDepth(1);
}

function drawBank(scene: Phaser.Scene, bank: Footprint, height: number) {
  const image = scene.textures.get(bankSource).getSourceImage();
  if (!(image instanceof HTMLImageElement)) return undefined;
  const source: HTMLImageElement = image;
  const base = corners(bank);
  const roof = corners(bank, height);
  const area = bounds([...base, ...roof]);
  const texture = scene.textures.createCanvas(bankTexture, area.width, area.height);
  if (!texture) return undefined;
  const context = texture.getContext();

  function face(
    topLeft: Point, topRight: Point, bottomLeft: Point,
    sourceX: number, sourceY: number, sourceHeight: number, sign = false,
  ) {
    const size = 512;
    context.setTransform(
      (topRight.x - topLeft.x) / size, (topRight.y - topLeft.y) / size,
      (bottomLeft.x - topLeft.x) / size, (bottomLeft.y - topLeft.y) / size,
      topLeft.x - area.x, topLeft.y - area.y,
    );
    context.drawImage(source, sourceX, sourceY, size, sourceHeight, 0, 0, size, size);
    if (sign) {
      context.font = "600 62px system-ui, sans-serif";
      context.textAlign = "center";
      context.fillStyle = "#d4f1ef";
      context.fillText("Б А Н К", 256, 113);
    }
  }

  face(roof[1], roof[2], base[1], 512, 0, 443);
  face(roof[3], roof[2], base[3], 0, 0, 443, true);
  face(roof[0], roof[1], roof[3], 0, 512, 512);
  texture.refresh();
  return area;
}

export function prepareBankCrossing(scene: Phaser.Scene, quarter: WorldSnapshot, height: number) {
  if (!Object.keys(assets).every((key) => scene.textures.exists(key))) return undefined;
  const bank = quarter.entities.find((entity) => entity.kind === "building" && entity.id === texturedBankId);
  if (!bank || bank.kind !== "building") return undefined;

  const bankBounds = drawBank(scene, bank, height);
  drawGround(scene, quarter.surfaces);
  scene.events.once("shutdown", () => {
    for (const key of [groundTexture, bankTexture]) {
      if (scene.textures.exists(key)) scene.textures.remove(key);
    }
  });
  return {
    bank: bankBounds && { ...bankBounds, key: bankTexture },
  };
}
