import Phaser from "phaser";
import { samplePolyline, signalPhaseAt } from "@sbs/contracts";
import type { EngineerMarker, Pedestrian, PedestrianSignal, RoadBarrier, Van, WorldEntity, WorldSnapshot } from "@sbs/contracts";
import {
  loadActorSprites, pedestrianFrame, pedestrianOriginY, pedestrianTexture, prepareVanSprite, vanFrame, vanTexture,
} from "./actor-sprites";
import {
  loadBankCrossing, prepareBankCrossing, spruceTexture, texturedBankId, texturedSpruceId,
} from "./bank-crossing-art";
import { corners, mapFrame, project } from "./map-geometry";
import type { Footprint, Point } from "./map-geometry";
import { drawWaterfront } from "./waterfront-art";

type Graphics = Phaser.GameObjects.Graphics;
type SceneEntity = WorldEntity | EngineerMarker;
type HitArea = { id: string; shape: Phaser.Geom.Rectangle };

const surfaceColor = { walkway: 0x9caec0, road: 0x44566b, square: 0xb7c9d6 };
const walls = {
  bank: { side: 0x28616a, front: 0x347880, edge: 0x174852, height: 83 },
  house: { side: 0x725965, front: 0x966d72, edge: 0x563e51, height: 72 },
  kiosk: { side: 0x77394b, front: 0x9d5260, edge: 0x5c3040, height: 55 },
};

function polygon(graphics: Graphics, points: Point[], color: number, alpha = 1) {
  graphics.fillStyle(color, alpha).fillPoints(points, true);
}

function tile(graphics: Graphics, footprint: Footprint, color: number, rise = 0, alpha = 1) {
  polygon(graphics, corners(footprint, rise), color, alpha);
}

function building(graphics: Graphics, entity: Extract<WorldEntity, { kind: "building" }>) {
  const { side, front, edge, height } = walls[entity.style];
  const base = corners(entity);
  const roof = corners(entity, height);

  polygon(graphics, [roof[1], roof[2], base[2], base[1]], side);
  polygon(graphics, [roof[2], roof[3], base[3], base[2]], front);
  tile(graphics, entity, 0xdce9f3, height);
  graphics.lineStyle(2, 0xf6fbff, 0.85).strokePoints(roof, true);

  const entrance = project(entity.entrance.x, entity.entrance.y);
  const doorWidth = entity.style === "bank" ? 0.62 : 0.4;
  const doorHeight = entity.style === "kiosk" ? 17 : 30;
  const doorLeft = project(entity.entrance.x - doorWidth / 2, entity.entrance.y);
  const doorRight = project(entity.entrance.x + doorWidth / 2, entity.entrance.y);
  polygon(graphics, [doorLeft, doorRight, { ...doorRight, y: doorRight.y - doorHeight },
    { ...doorLeft, y: doorLeft.y - doorHeight }], edge);
  graphics.fillStyle(0xd0dfeb).fillCircle(entrance.x + 5, entrance.y - doorHeight / 2, 2);

  const windows = Math.floor(entity.width / 0.6);
  for (let index = 0; index < windows; index += 1) {
    const x = entity.x + (index + 0.5) * entity.width / windows;
    const left = project(x - 0.16, entity.y + entity.depth);
    const right = project(x + 0.16, entity.y + entity.depth);
    const top = height * 0.72;
    const bottom = height * 0.5;
    polygon(graphics, [
      { x: left.x, y: left.y - top }, { x: right.x, y: right.y - top },
      { x: right.x, y: right.y - bottom }, { x: left.x, y: left.y - bottom },
    ], entity.style === "bank" ? 0x99d3d9 : 0xffdb9c);
  }

  return new Phaser.Geom.Rectangle(
    Math.min(roof[3].x, roof[0].x),
    roof[0].y,
    roof[1].x - roof[3].x,
    base[2].y - roof[0].y,
  );
}

function lamp(graphics: Graphics, point: Point, lit: boolean) {
  const { x, y } = point;
  if (lit) {
    graphics.fillStyle(0xf6b953, 0.25).fillEllipse(x, y, 100, 49);
    graphics.fillStyle(0xffd486, 0.42).fillEllipse(x, y, 61, 29);
    graphics.fillStyle(0xffca74, 0.22).fillCircle(x + 9, y - 51, 24);
  }
  graphics.lineStyle(4, 0x263e53).lineBetween(x, y, x, y - 55);
  graphics.lineStyle(3, 0x263e53).lineBetween(x, y - 55, x + 12, y - 55);
  graphics.fillStyle(lit ? 0xffe6a3 : 0x657a8b).fillRect(x + 3, y - 55, 14, 8);
}

function tree(graphics: Graphics, { x, y }: Point) {
  graphics.fillStyle(0x5e493d).fillRect(x - 5, y - 24, 10, 25);
  for (const [rise, radius] of [[15, 46], [42, 38], [65, 27]]) {
    graphics.fillStyle(0x246e65).fillTriangle(x - radius, y - rise, x + radius, y - rise, x, y - rise - 46);
    graphics.lineStyle(4, 0xc4e4e6, 0.8).lineBetween(x - radius + 3, y - rise, x, y - rise + 4);
  }
  graphics.fillStyle(0xffd685).fillCircle(x, y - 113, 7);
  graphics.fillStyle(0xd56c75).fillCircle(x - 17, y - 49, 5).fillCircle(x + 22, y - 27, 4);
  graphics.fillStyle(0xffce70).fillCircle(x + 9, y - 61, 4).fillCircle(x - 27, y - 25, 4);
}

function pedestrian(graphics: Graphics, entity: Pedestrian, now: number) {
  const { x, y } = project(entity.x, entity.y);
  const pace = entity.travel.status === "moving" ? Math.sin(now / 85) : 0;
  graphics.fillStyle(0x304055).fillEllipse(x, y, 26, 10);
  graphics.lineStyle(4, 0x2d3e51)
    .lineBetween(x - 5, y - 10, x - 5 + pace * 6, y)
    .lineBetween(x + 5, y - 10, x + 5 - pace * 6, y - Math.max(0, pace) * 4);
  graphics.fillStyle(0xb1364a).fillTriangle(x - 13, y - 5, x + 13, y - 5, x, y - 38);
  graphics.fillStyle(0xf5ebea).fillRect(x - 11, y - 10, 22, 5).fillCircle(x, y - 32, 8);
  graphics.fillStyle(0xc34755).fillTriangle(x - 10, y - 35, x + 10, y - 35, x - 1, y - 47);

  const gesture = entity.gesture;
  if (gesture && gesture.startsAt <= now && now < gesture.endsAt) {
    const wave = Math.sin((now - gesture.startsAt) / 115) * 5;
    const handX = x + 19 + wave;
    graphics.lineStyle(5, 0xb1364a).lineBetween(x + 8, y - 27, x + 15, y - 28);
    graphics.lineStyle(5, 0xb1364a).lineBetween(x + 15, y - 28, handX, y - 44);
    graphics.fillStyle(0xf5ebea).fillCircle(handX, y - 44, 4);
  }
  return new Phaser.Geom.Rectangle(x - 18, y - 49, 44, 56);
}

function paintSignal(graphics: Graphics, entity: PedestrianSignal, allowPedestrians: boolean) {
  const { x, y } = project(entity.x, entity.y);
  graphics.lineStyle(4, 0x263e53).lineBetween(x, y, x, y - 44);
  graphics.fillStyle(0x253444).fillRoundedRect(x - 9, y - 49, 18, 30, 4);
  graphics.fillStyle(allowPedestrians ? 0x683e42 : 0xff766c).fillCircle(x, y - 41, 5);
  graphics.fillStyle(allowPedestrians ? 0x88e9b5 : 0x346356).fillCircle(x, y - 28, 5);
  return new Phaser.Geom.Rectangle(x - 12, y - 52, 24, 58);
}

function crossing(graphics: Graphics, entity: Extract<WorldEntity, { kind: "crossing" }>) {
  const { x, y } = project(entity.sign.x, entity.sign.y);
  graphics.lineStyle(4, 0x2d455d).lineBetween(x, y, x, y - 48);
  graphics.fillStyle(0x315e8b).fillRoundedRect(x - 13, y - 54, 26, 23, 3);
  graphics.fillStyle(0xe4eff7).fillTriangle(x - 9, y - 36, x + 9, y - 36, x, y - 50);
}

function orientedPoint(
  entity: { x: number; y: number; heading: number }, ahead: number, across: number, height = 0,
) {
  const cosine = Math.cos(entity.heading);
  const sine = Math.sin(entity.heading);
  const point = project(entity.x + ahead * cosine - across * sine, entity.y + ahead * sine + across * cosine);
  return { ...point, y: point.y - height };
}

function vanBody(graphics: Graphics, van: Van | EngineerMarker) {
  const base = [
    orientedPoint(van, -0.44, -0.23), orientedPoint(van, 0.46, -0.23),
    orientedPoint(van, 0.46, 0.23), orientedPoint(van, -0.44, 0.23),
  ];
  const top = base.map((point) => ({ x: point.x, y: point.y - 20 }));
  const anchor = project(van.x, van.y);
  graphics.fillStyle(0x1d2c3b, 0.55).fillEllipse(anchor.x, anchor.y + 3, 63, 24);

  for (const [index, corner] of base.entries()) {
    const next = (index + 1) % base.length;
    if ((corner.y + base[next].y) / 2 < anchor.y) continue;
    polygon(graphics, [top[index], top[next], base[next], corner], index % 2 ? 0x216578 : 0x2a8292);
  }

  polygon(graphics, top, 0xcbe6e7);
  polygon(graphics, [
    orientedPoint(van, 0.18, -0.19, 20), orientedPoint(van, 0.34, -0.19, 20),
    orientedPoint(van, 0.34, 0.19, 20), orientedPoint(van, 0.18, 0.19, 20),
  ], 0x354f65);
  for (const side of [-0.15, 0.15]) {
    const headlight = orientedPoint(van, 0.46, side, 6);
    graphics.fillStyle(0xffdf8d).fillCircle(headlight.x, headlight.y, 3);
  }
  return new Phaser.Geom.Rectangle(anchor.x - 39, anchor.y - 40, 78, 60);
}

function roadBarrier(graphics: Graphics, barrier: Pick<RoadBarrier, "x" | "y" | "heading">, open = false) {
  const left = orientedPoint(barrier, 0, -0.57);
  const right = orientedPoint(barrier, 0, 0.57);
  const leftTop = { ...left, y: left.y - 17 };
  const rightTop = { ...right, y: right.y - 17 };
  graphics.lineStyle(4, 0x334a60)
    .lineBetween(left.x, left.y, leftTop.x, leftTop.y)
    .lineBetween(right.x, right.y, rightTop.x, rightTop.y);
  if (open) {
    graphics.lineStyle(8, 0xffe6be).lineBetween(leftTop.x, leftTop.y, leftTop.x, leftTop.y - 36);
    graphics.lineStyle(8, 0xb55042).lineBetween(leftTop.x, leftTop.y - 14, leftTop.x, leftTop.y - 22);
    return new Phaser.Geom.Rectangle(leftTop.x - 8, leftTop.y - 41, 16, 63);
  }
  graphics.lineStyle(10, 0xffe6be).lineBetween(leftTop.x, leftTop.y, rightTop.x, rightTop.y);
  for (const stripe of [-0.4, -0.1, 0.2]) {
    const start = orientedPoint(barrier, 0, stripe, 17);
    const end = orientedPoint(barrier, 0, stripe + 0.15, 17);
    graphics.lineStyle(10, 0xb55042).lineBetween(start.x, start.y, end.x, end.y);
  }
  return new Phaser.Geom.Rectangle(
    Math.min(left.x, right.x) - 8, Math.min(leftTop.y, rightTop.y) - 8,
    Math.abs(right.x - left.x) + 16, Math.abs(right.y - left.y) + 33,
  );
}

function depthOf(entity: SceneEntity) {
  if (entity.kind === "building") return entity.x + entity.y + entity.width + entity.depth;
  if (entity.kind === "crossing") return entity.sign.x + entity.sign.y;
  return entity.x + entity.y;
}

export class QuarterScene extends Phaser.Scene {
  private ground!: Graphics;
  private markings!: Graphics;
  private graphics!: Graphics;
  private entityGraphics = new Map<string, Graphics>();
  private entityImages = new Map<string, Phaser.GameObjects.Image>();
  private bankCrossing: ReturnType<typeof prepareBankCrossing>;
  private animating = false;
  private nextSignalChange = Infinity;
  private hitAreas: HitArea[] = [];
  private ready = false;
  private centered = true;

  constructor(
    private quarter: WorldSnapshot,
    private serverTimeOffset: number,
    private selectedId: string,
    private readonly onSelect: (id: string) => void,
    private readonly onAtmPositions: (positions: ReadonlyMap<string, Point>) => void,
  ) {
    super("quarter");
  }

  preload() {
    loadActorSprites(this);
    if (this.quarter.mapArt === "bank-crossing") loadBankCrossing(this);
  }

  create() {
    this.ground = this.add.graphics();
    const { size, waterfront } = this.quarter;
    if (waterfront) drawWaterfront(this.add.graphics().setDepth(1), size, waterfront);
    this.markings = this.add.graphics().setDepth(2);
    this.graphics = this.add.graphics().setDepth(3);
    prepareVanSprite(this);
    if (this.quarter.mapArt === "bank-crossing") {
      this.bankCrossing = prepareBankCrossing(this, this.quarter, walls.bank.height);
    }
    this.ready = true;
    this.draw();
    this.resetView();

    let drag: { x: number; y: number; scrollX: number; scrollY: number } | undefined;
    const camera = this.cameras.main;
    this.input.on("pointerdown", (pointer: Phaser.Input.Pointer) => {
      if (pointer.button !== 0) return;
      drag = { x: pointer.x, y: pointer.y, scrollX: camera.scrollX, scrollY: camera.scrollY };
    });
    this.input.on("pointermove", (pointer: Phaser.Input.Pointer) => {
      if (!drag || !pointer.isDown) return;
      const dx = pointer.x - drag.x;
      const dy = pointer.y - drag.y;
      if (Math.hypot(dx, dy) < 4) return;
      this.centered = false;
      camera.setScroll(drag.scrollX - dx / camera.zoom, drag.scrollY - dy / camera.zoom);
      this.updateAtmPositions();
    });
    this.input.on("pointerup", (pointer: Phaser.Input.Pointer) => {
      if (drag && Math.hypot(pointer.x - drag.x, pointer.y - drag.y) < 4) {
        const point = camera.getWorldPoint(pointer.x, pointer.y);
        for (let index = this.hitAreas.length - 1; index >= 0; index -= 1) {
          const area = this.hitAreas[index];
          if (area.shape.contains(point.x, point.y)) {
            this.onSelect(area.id);
            break;
          }
        }
      }
      drag = undefined;
    });
    this.input.on("pointerupoutside", () => { drag = undefined; });
    this.input.on("wheel", (_pointer: unknown, _objects: unknown, _dx: number, dy: number) => {
      this.zoom(dy < 0 ? 1.12 : 1 / 1.12);
    });

    const onResize = () => {
      if (this.centered) this.resetView();
      else this.updateAtmPositions();
    };
    this.scale.on("resize", onResize);
    this.events.once("shutdown", () => {
      this.ready = false;
      this.entityGraphics.clear();
      this.entityImages.clear();
      this.scale.off("resize", onResize);
    });
  }

  renderQuarter(quarter: WorldSnapshot, serverTimeOffset: number, selectedId: string) {
    this.quarter = quarter;
    this.serverTimeOffset = serverTimeOffset;
    this.selectedId = selectedId;
    if (this.ready) this.draw();
  }

  zoom(factor: number) {
    if (!this.ready) return;
    this.centered = false;
    const camera = this.cameras.main;
    const minimum = Math.min(0.22, this.fitZoom());
    camera.setZoom(Phaser.Math.Clamp(camera.zoom * factor, minimum, 1.6));
    this.updateAtmPositions();
  }

  resetView() {
    if (!this.ready) return;
    this.centered = true;
    const camera = this.cameras.main;
    const { center } = mapFrame(this.quarter);
    camera.setZoom(this.fitZoom());
    camera.centerOn(center.x, center.y);
    this.updateAtmPositions();
  }

  private updateAtmPositions() {
    const { width, height, scrollX, scrollY, zoom } = this.cameras.main;
    const centerX = width / 2;
    const centerY = height / 2;
    const { bank, locations } = this.quarter;
    const bankIds = new Set(locations?.flatMap((location) => location.kind === "bank" ? [location.mapEntityId] : [])
      ?? (bank ? [bank.mapEntityId] : []));
    const positions = new Map<string, Point>();
    for (const entity of this.quarter.entities) {
      if (entity.kind !== "building" || !bankIds.has(entity.id)) continue;
      const roof = project(entity.x + entity.width / 2, entity.y + entity.depth / 2);
      const x = centerX + (roof.x - scrollX - centerX) * zoom;
      const y = centerY + (roof.y - walls[entity.style].height - scrollY - centerY) * zoom - 5;
      if (x > 0 && x < width && y > 18 && y < height + 18) positions.set(entity.id, { x, y });
    }
    this.onAtmPositions(positions);
  }

  private fitZoom() {
    const { width, height } = mapFrame(this.quarter);
    const camera = this.cameras.main;
    return Math.min(camera.width / width, camera.height / height, 1);
  }

  update() {
    const now = performance.now() + this.serverTimeOffset;
    if (this.animating || now >= this.nextSignalChange) this.drawEntities(now);
  }

  private draw() {
    this.drawGround();
    this.drawEntities(performance.now() + this.serverTimeOffset);
  }

  private drawGround() {
    const { size, surfaces, laneMarkings, entities, closedEdges, roadEvents, self } = this.quarter;
    const ground = this.ground.clear();
    const island = { x: 0, y: 0, ...size };

    tile(ground, island, 0x152637, -19);
    for (let rise = -16; rise < 0; rise += 4) tile(ground, island, 0x7794af, rise);
    tile(ground, island, 0xd8e6f1);

    for (let x = 1; x < size.width; x += 1) {
      const start = project(x, 0);
      const end = project(x, size.depth);
      ground.lineStyle(1, 0xf4faff, 0.5).lineBetween(start.x, start.y, end.x, end.y);
    }
    for (let y = 1; y < size.depth; y += 1) {
      const start = project(0, y);
      const end = project(size.width, y);
      ground.lineStyle(1, 0xf4faff, 0.5).lineBetween(start.x, start.y, end.x, end.y);
    }
    for (const surface of surfaces) tile(ground, surface, surfaceColor[surface.kind]);

    const graphics = this.markings.clear();
    for (const marking of laneMarkings) tile(graphics, marking, 0xbcc9d4);

    for (const entity of entities) {
      if (entity.kind !== "crossing") continue;
      const area = entity.crosswalk;
      const gap = area.depth / 7;
      for (let stripe = 0; stripe < 7; stripe += 1) {
        tile(graphics, { ...area, y: area.y + gap * stripe, depth: gap * 0.56 }, 0xf0f6fb);
      }
    }

    const route = self?.travel;
    if (route?.route) {
      const shown = route.reason ? route.route.slice(0, 1) : route.route;
      for (const section of shown) {
        graphics.lineStyle(7, 0x66ccda, 0.9)
          .strokePoints(section.geometry.map((point) => project(point.x, point.y)), false);
      }
    }
    if (route?.offer && route.offer.geometry.length > 1) {
      graphics.lineStyle(5, 0xddbcff, 0.9)
        .strokePoints(route.offer.geometry.map((point) => project(point.x, point.y)), false);
    }

    for (const edge of closedEdges) {
      graphics.lineStyle(17, 0xd86958, 0.65)
        .strokePoints(edge.geometry.map((point) => project(point.x, point.y)), false);
    }
    const orderedEvents = [...roadEvents.filter(({ effect }) => effect === "delayed"),
      ...roadEvents.filter(({ effect }) => effect === "blocked")];
    for (const event of orderedEvents) {
      const delayed = event.effect === "delayed";
      for (const edge of event.edges) {
        graphics.lineStyle(delayed ? 9 : 17, delayed ? 0xedb34f : 0xd86958, 0.65)
          .strokePoints(edge.geometry.map((point) => project(point.x, point.y)), false);
      }
    }
  }

  private drawEntities(now: number) {
    this.animating = false;
    this.nextSignalChange = Infinity;
    const entities: SceneEntity[] = [...this.quarter.entities, ...this.quarter.engineers].map((entity) => {
      if (entity.kind !== "van" && entity.kind !== "pedestrian" && entity.kind !== "engineer") return entity;
      if (entity.kind === "pedestrian" && entity.gesture && now < entity.gesture.endsAt) this.animating = true;
      if (entity.travel.status !== "moving") return entity;
      this.animating = true;
      const { geometry, startsAt, endsAt } = entity.travel.section;
      return { ...entity, ...samplePolyline(geometry, (now - startsAt) / (endsAt - startsAt)) };
    });
    this.hitAreas = [];
    const graphics = this.graphics.clear().setDepth(entities.length * 2 + 5);
    const sorted = entities.sort((a, b) => depthOf(a) - depthOf(b));
    for (const [index, entity] of sorted.entries()) {
      const area = this.paintLayeredEntity(entity, index * 2 + 3, now);
      this.hitAreas.push({ id: entity.id, shape: area });
    }
    this.removeDepartedLayers(entities);

    const own = entities.find((entity) => entity.id === this.quarter.self?.playerId && entity.kind === "engineer");
    if (own) {
      const pin = project(own.x, own.y);
      graphics.fillStyle(0x152637, 0.9).fillCircle(pin.x, pin.y - 30, 8)
        .fillStyle(0x7be6ed).fillCircle(pin.x, pin.y - 30, 5);
    }

    const marked = entities.find((entity) => entity.id === this.selectedId);
    if (marked) {
      const base = marked.kind === "building" ? marked.entrance : marked;
      const point = project(base.x, base.y);
      graphics.lineStyle(3, 0xffd27d, 0.95).strokeEllipse(point.x, point.y + 3, 38, 17);
    }
  }

  private removeDepartedLayers(entities: SceneEntity[]) {
    const visibleIds = new Set(entities.map(({ id }) => id));
    for (const layers of [this.entityGraphics, this.entityImages]) {
      for (const [id, layer] of layers) {
        if (visibleIds.has(id)) continue;
        layer.destroy();
        layers.delete(id);
      }
    }
  }

  private paintLayeredEntity(entity: SceneEntity, depth: number, now: number) {
    let graphics = this.entityGraphics.get(entity.id);
    if (!graphics) {
      graphics = this.add.graphics();
      this.entityGraphics.set(entity.id, graphics);
    }
    graphics.clear().setDepth(depth);
    const { x, y } = project(entity.x, entity.y);
    const bank = this.bankCrossing?.bank;
    if (entity.id === texturedBankId && bank) {
      this.artImage(entity.id, bank.key, depth).setPosition(bank.x, bank.y).setOrigin(0);
      return new Phaser.Geom.Rectangle(bank.x, bank.y, bank.width, bank.height);
    }
    if (this.bankCrossing && entity.id === texturedSpruceId) {
      graphics.fillStyle(0x24374a, 0.25).fillEllipse(x, y, 72, 22);
      this.artImage(entity.id, spruceTexture, depth).setPosition(x, y + 3).setOrigin(0.5, 1).setScale(0.5);
      return new Phaser.Geom.Rectangle(x - 40, y - 121, 80, 126);
    }
    if ((entity.kind === "van" || entity.kind === "engineer") && this.textures.exists(vanTexture)) {
      graphics.fillStyle(0x1d2c3b, 0.38).fillEllipse(x, y + 3, 62, 24);
      this.artImage(entity.id, vanTexture, depth, vanFrame(entity.heading))
        .setPosition(x, y + 12).setOrigin(0.5, 1).setScale(0.27);
      return new Phaser.Geom.Rectangle(x - 42, y - 62, 84, 79);
    }
    if (entity.kind === "pedestrian" && this.textures.exists(pedestrianTexture)) {
      const { frame, flipX } = pedestrianFrame(entity, now);
      graphics.fillStyle(0x26374a, 0.32).fillEllipse(x, y, 24, 9);
      this.artImage(entity.id, pedestrianTexture, depth, frame)
        .setPosition(x, y).setOrigin(0.5, pedestrianOriginY).setScale(0.5).setFlipX(flipX);
      return new Phaser.Geom.Rectangle(x - 19, y - 55, 38, 60);
    }
    this.entityImages.get(entity.id)?.setVisible(false);
    return this.paintEntity(graphics, entity, now);
  }

  private artImage(id: string, key: string, depth: number, frame?: string | number) {
    let image = this.entityImages.get(id);
    if (!image) {
      image = this.add.image(0, 0, key, frame);
      this.entityImages.set(id, image);
    }
    if (image.texture.key !== key || (frame !== undefined && image.frame.name !== frame)) image.setTexture(key, frame);
    return image.setDepth(depth + 1).setVisible(true);
  }

  private paintEntity(graphics: Graphics, entity: SceneEntity, now: number) {
    const { x, y } = project(entity.x, entity.y);
    if (entity.kind === "building") return building(graphics, entity);
    if (entity.kind === "van" || entity.kind === "engineer") return vanBody(graphics, entity);
    if (entity.kind === "barrier") return roadBarrier(graphics, entity);
    if (entity.kind === "gate") {
      const parking = this.quarter.locations?.find((location) => location.mapEntityId === entity.id);
      return roadBarrier(graphics, entity, parking?.kind === "parking" && parking.gateOpen);
    }
    if (entity.kind === "crossing") {
      const sign = project(entity.sign.x, entity.sign.y);
      crossing(graphics, entity);
      this.hitAreas.push({ id: entity.id, shape: new Phaser.Geom.Rectangle(sign.x - 16, sign.y - 57, 32, 63) });
      return new Phaser.Geom.Rectangle(x - 26, y - 17, 52, 34);
    }
    if (entity.kind === "tree") {
      tree(graphics, { x, y });
      return new Phaser.Geom.Rectangle(x - 45, y - 118, 90, 124);
    }
    if (entity.kind === "pedestrian") return pedestrian(graphics, entity, now);
    if (entity.kind === "signal") {
      const phase = signalPhaseAt(entity, now);
      this.nextSignalChange = Math.min(this.nextSignalChange, phase.endsAt);
      return paintSignal(graphics, entity, phase.allowPedestrians);
    }
    if (entity.kind === "lamp") lamp(graphics, { x, y }, entity.lit);
    return new Phaser.Geom.Rectangle(x - 15, y - 65, 39, 72);
  }
}
