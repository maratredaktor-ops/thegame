import type Phaser from "phaser";
import type { Quarter } from "@sbs/contracts";
import { corners, project } from "./map-geometry";

type Graphics = Phaser.GameObjects.Graphics;
type Vertex = [x: number, y: number, height?: number];
type Waterfront = NonNullable<Quarter["waterfront"]>;

const waterLevel = -26;
const snow = 0xe6eef8;
const iron = 0x30445d;
const amber = 0xffc36e;
const cream = 0xffedb5;

function raised([x, y, height = 0]: Vertex) {
  const point = project(x, y);
  return { x: point.x, y: point.y - height };
}

function shape(graphics: Graphics, vertices: Vertex[], color: number, alpha = 1) {
  graphics.fillStyle(color, alpha).fillPoints(vertices.map(raised), true);
}

function tile(graphics: Graphics, x: number, y: number, width: number, depth: number, color: number, height = 0) {
  graphics.fillStyle(color).fillPoints(corners({ x, y, width, depth }, height), true);
}

function line(graphics: Graphics, start: Vertex, end: Vertex, color: number, width = 1, alpha = 1) {
  const a = raised(start);
  const b = raised(end);
  graphics.lineStyle(width, color, alpha).lineBetween(a.x, a.y, b.x, b.y);
}

function river(graphics: Graphics, width: number, bank: number, depth: number) {
  tile(graphics, 0, bank, width, depth, 0x102942, waterLevel - 5);
  tile(graphics, 0, bank, width, depth, 0x183b5d, waterLevel);
  tile(graphics, 0, bank, width, depth * 0.22, 0x122f4d, waterLevel);
  tile(graphics, 0, bank + depth * 0.76, width, depth * 0.24, 0x1b4264, waterLevel);

  // The repeated pattern keeps ripples fixed as the camera moves.
  for (let index = 0; index < Math.ceil(width * 9); index += 1) {
    const x = (index * 0.731) % width;
    const y = bank + depth * (0.03 + 0.94 * ((index * 0.381) % 1));
    const length = 0.11 + 0.72 * ((index * 0.618) % 1);
    line(graphics, [x, y, waterLevel], [Math.min(width, x + length), y, waterLevel],
      index % 4 === 0 ? 0x71acc5 : 0x39759c, index % 4 === 0 ? 1.5 : 2, 0.42);
  }
  for (const [along, across, scale] of [
    [0.19, 0.75, 0.42], [0.25, 0.86, 0.68], [0.48, 0.23, 0.39], [0.63, 0.72, 0.78],
    [0.65, 0.85, 0.37], [0.70, 0.69, 0.52], [0.85, 0.78, 0.44], [0.94, 0.47, 0.57],
  ]) {
    const x = width * along;
    const y = bank + depth * across;
    const radius = scale * width / 35;
    const drift = scale * depth / 4.2;
    const outline: Vertex[] = [
      [x - radius, y, waterLevel], [x - radius * 0.48, y - drift * 0.45, waterLevel],
      [x + radius * 0.52, y - drift * 0.35, waterLevel], [x + radius, y + drift * 0.08, waterLevel],
      [x + radius * 0.35, y + drift * 0.49, waterLevel], [x - radius * 0.57, y + drift * 0.35, waterLevel],
    ];
    shape(graphics, outline, 0x477da2);
    shape(graphics, outline.map(([px, py]) => [px, py, waterLevel + 5]), 0xb9d3e6);
    line(graphics, [x - radius * 0.48, y - drift * 0.3, waterLevel + 5],
      [x + radius * 0.43, y - drift * 0.25, waterLevel + 5], snow, 2, 0.8);
  }
}

function reflection(graphics: Graphics, x: number, y: number, depth: number) {
  const origin = raised([x, y, waterLevel]);
  for (let row = 0; row < 7; row += 1) {
    const offset = depth * row / 7;
    const length = 11 + (row * 11) % 18;
    const shift = (row * 7) % 9 - 4;
    graphics.lineStyle(row % 3 === 0 ? 3 : 1.5, amber, 0.64 - row * 0.07)
      .lineBetween(origin.x + shift - length / 2, origin.y + offset,
        origin.x + shift + length / 2, origin.y + offset + 1);
  }
}

function quay(graphics: Graphics, width: number, start: number, bank: number) {
  shape(graphics, [[0, bank], [width, bank], [width, bank, waterLevel], [0, bank, waterLevel]], 0x647791);
  shape(graphics, [[width, start], [width, bank], [width, bank, waterLevel], [width, start, -18]], 0x8599af);
  for (const height of [-7, -17]) {
    line(graphics, [0, bank, height], [width, bank, height], 0x435972, 1.5);
  }
  const courses = Math.ceil(width / 0.56);
  for (let index = 0; index < courses; index += 1) {
    const x = width * index / courses;
    const middle = x + width / courses / 2;
    line(graphics, [x, bank, -7], [x, bank, -17], 0x506178);
    line(graphics, [middle, bank, -17], [middle, bank, waterLevel], 0x506178);
  }

  const depth = bank - start;
  tile(graphics, 0, start, width, depth, snow);
  tile(graphics, 0, start + depth * 0.21, width, depth * 0.58, 0xa2b4c9);
  for (let index = 1; index < Math.ceil(width * 1.8); index += 1) {
    const x = index / Math.ceil(width * 1.8) * width;
    line(graphics, [x, start + depth * 0.21], [x, start + depth * 0.79], 0x8299b2);
  }
  for (const across of [0.21, 0.5, 0.79, 0.97]) {
    line(graphics, [0, start + depth * across], [width, start + depth * across], 0xf2f7ff, 2, 0.65);
  }
}

function railing(graphics: Graphics, start: Vertex, end: Vertex, panels: number) {
  const [x, y] = start;
  const [right, far] = end;
  const at = (fraction: number, height: number): Vertex =>
    [x + (right - x) * fraction, y + (far - y) * fraction, height];
  line(graphics, at(0, 7), at(1, 7), iron, 2);
  line(graphics, at(0, 19), at(1, 19), iron, 3.5);
  line(graphics, at(0, 20.5), at(1, 20.5), 0xb6c5d5, 1.5);

  for (let index = 0; index <= panels * 3; index += 1) {
    const post = index % 3 === 0;
    const fraction = index / (panels * 3);
    line(graphics, at(fraction, post ? 0 : 7), at(fraction, post ? 22 : 19), iron, post ? 4 : 1.25);
  }
}

function lantern(graphics: Graphics, x: number, y: number, height = 60) {
  const base = raised([x, y]);
  const light = raised([x, y, height]);
  for (const radius of [18, 12, 8]) {
    graphics.fillStyle(amber, 0.12).fillCircle(light.x, light.y, radius);
  }
  graphics.fillStyle(amber, 0.27).fillEllipse(base.x, base.y + 2, 62, 23);
  graphics.fillStyle(cream, 0.26).fillEllipse(base.x, base.y, 36, 12);
  line(graphics, [x, y], [x, y, height - 4], iron, 4);
  line(graphics, [x, y], [x, y, 11], iron, 7);
  graphics.fillStyle(iron).fillTriangle(light.x - 8, light.y - 5, light.x + 8, light.y - 5, light.x, light.y - 12);
  graphics.fillStyle(cream).fillRoundedRect(light.x - 5, light.y - 5, 10, 11, 2);
  graphics.fillStyle(snow).fillCircle(light.x, light.y - 11, 2.5);
}

function bench(graphics: Graphics, x: number, y: number) {
  const left = x - 0.33;
  const right = x + 0.33;
  for (const end of [left, right]) {
    line(graphics, [end, y + 0.13], [end, y + 0.13, 9], iron, 3);
    line(graphics, [end, y], [end, y, 20], iron, 3);
  }
  tile(graphics, left, y, right - left, 0.16, 0xa66c46, 10);
  line(graphics, [left, y, 15], [right, y, 15], 0x734832, 4);
  line(graphics, [left, y, 20], [right, y, 20], 0xaa754d, 6);
  line(graphics, [left, y, 23], [right, y, 23], snow, 2.5);
}

function spruce(graphics: Graphics, x: number, y: number, scale: number) {
  const base = raised([x, y]);
  graphics.fillStyle(0x68849f, 0.35).fillEllipse(base.x, base.y, 48 * scale, 16 * scale);
  line(graphics, [x, y], [x, y, 19 * scale], 0x604c48, 5);
  for (const [height, spread] of [[10, 25], [25, 20], [40, 15]]) {
    const top = base.y - (height + 29) * scale;
    const foot = base.y - height * scale;
    const radius = spread * scale;
    graphics.fillStyle(0x234d53).fillTriangle(base.x - radius, foot, base.x + radius, foot, base.x, top);
    graphics.fillStyle(0xc5deed).fillTriangle(base.x - radius * 0.82, foot - 5 * scale,
      base.x + radius * 0.67, foot - 8 * scale, base.x, top);
  }
}

function bridge(graphics: Graphics, x: number, width: number, bank: number, depth: number) {
  const right = x + width;
  const landing = bank + depth * 0.79;
  const end = bank + depth * 0.94;
  const arch: Vertex[] = Array.from({ length: 19 }, (_, index) => {
    const span = index / 18;
    return [right, bank + (landing - bank) * span, waterLevel + 20 * Math.sin(Math.PI * span)];
  });
  shape(graphics, [[right, bank], [right, landing], ...arch.slice().reverse()], 0x8c7c78);
  graphics.lineStyle(4, amber).strokePoints(arch.map(raised), false);
  const platformStart = x - width * 0.65;
  const platformWidth = width * 2.3;
  shape(graphics, [[platformStart, end], [platformStart + platformWidth, end],
    [platformStart + platformWidth, end, waterLevel], [platformStart, end, waterLevel]], 0x62768e);
  tile(graphics, platformStart, landing, platformWidth, end - landing, snow);
  railing(graphics, [platformStart, end], [platformStart + platformWidth, end], 4);
  tile(graphics, x, bank, width, landing - bank, 0xb6c5d5);
  for (const side of [x, right]) {
    line(graphics, [side, bank], [side, landing], snow, 5);
    railing(graphics, [side, bank], [side, landing], 6);
    for (let bulb = 1; bulb < 18; bulb += 1) {
      const light = raised([side, bank + (landing - bank) * bulb / 18, 18 - 6 * Math.sin(Math.PI * bulb / 18)]);
      graphics.fillStyle(amber, 0.25).fillCircle(light.x, light.y, 5);
      graphics.fillStyle(cream).fillCircle(light.x, light.y, 2.25);
    }
  }
  lantern(graphics, x, landing + (end - landing) * 0.55, 48);
  lantern(graphics, right, bank, 48);
}

function boat(graphics: Graphics, x: number, y: number, length: number, beam: number) {
  const hull = (height: number): Vertex[] => [
    [x, y + beam * 0.16, height], [x + length * 0.86, y, height], [x + length, y + beam * 0.45, height],
    [x + length * 0.81, y + beam, height], [x + length * 0.06, y + beam, height],
  ];
  const waterline = hull(waterLevel);
  const deck = hull(waterLevel + 14);
  shape(graphics, [deck[2], deck[3], deck[4], waterline[4], waterline[3], waterline[2]], 0xeee1ca);
  line(graphics, [x + length * 0.06, y + beam, waterLevel + 4],
    [x + length * 0.81, y + beam, waterLevel + 4], 0x9b513e, 3);
  shape(graphics, deck, 0x956e51);

  const cabin = { x: x + length * 0.15, y: y + beam * 0.19, width: length * 0.59, depth: beam * 0.67 };
  const top = waterLevel + 36;
  const front = cabin.y + cabin.depth;
  const right = cabin.x + cabin.width;
  shape(graphics, [[right, cabin.y, top], [right, front, top], [right, front, waterLevel + 14],
    [right, cabin.y, waterLevel + 14]], 0x587588);
  shape(graphics, [[cabin.x, front, top], [right, front, top], [right, front, waterLevel + 14],
    [cabin.x, front, waterLevel + 14]], 0x355266);
  for (let window = 0; window < 7; window += 1) {
    const start = cabin.x + cabin.width * (window + 0.2) / 7;
    line(graphics, [start, front, top - 10], [start + cabin.width * 0.67 / 7, front, top - 10], amber, 8);
  }
  tile(graphics, cabin.x - length * 0.02, cabin.y, cabin.width + length * 0.04, cabin.depth, snow, top);
  line(graphics, [x + length * 0.64, y + beam / 2, top], [x + length * 0.64, y + beam / 2, top + 18], iron, 3);
  const bowLight = raised([x + length * 0.94, y + beam * 0.44, waterLevel + 15]);
  graphics.fillStyle(cream).fillCircle(bowLight.x, bowLight.y, 3.5);
}

export function drawWaterfront(graphics: Graphics, size: Quarter["size"], art: Waterfront) {
  const { width, depth } = size;
  const bank = depth + art.promenadeDepth;
  const riverDepth = art.riverDepth;
  const bridgeStart = width * 0.095;
  const bridgeWidth = width * 0.035;
  const railY = bank - art.promenadeDepth * 0.045;
  const lights = Array.from({ length: 14 }, (_, index) => width * (index + 0.48) / 14);

  river(graphics, width, bank, riverDepth);
  for (const x of lights) reflection(graphics, x, bank + riverDepth * 0.08, riverDepth * 10);
  for (const offset of [0.16, 0.36, 0.54, 0.71]) {
    reflection(graphics, width * (0.31 + offset * 0.11), bank + riverDepth * 0.6, riverDepth * 7);
  }
  for (const across of [0.33, 0.55, 0.74]) {
    reflection(graphics, bridgeStart + bridgeWidth, bank + riverDepth * across, riverDepth * 4);
  }
  quay(graphics, width, depth, bank);
  bridge(graphics, bridgeStart, bridgeWidth, bank, riverDepth);
  railing(graphics, [0, railY], [bridgeStart, railY], Math.ceil(bridgeStart));
  railing(graphics, [bridgeStart + bridgeWidth, railY], [width, railY], Math.ceil(width - bridgeStart - bridgeWidth));
  for (const [index, x] of lights.entries()) {
    if (x > bridgeStart - bridgeWidth && x < bridgeStart + bridgeWidth * 1.7) continue;
    const y = depth + art.promenadeDepth * 0.69;
    lantern(graphics, x, y);
    const furnitureX = Math.min(width * 0.98, x + width / 36);
    if (index % 2 === 0) spruce(graphics, furnitureX, depth + art.promenadeDepth * 0.22, 0.73);
    else bench(graphics, furnitureX, depth + art.promenadeDepth * 0.34);
  }
  boat(graphics, width * 0.31, bank + riverDepth * 0.31, width * 0.11, riverDepth * 0.21);
}
