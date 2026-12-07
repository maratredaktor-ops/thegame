import type Phaser from "phaser";
import type { Pedestrian } from "@sbs/contracts";

export const vanTexture = "service-van";
export const pedestrianTexture = "ded-moroz";
const cellWidth = 112;
const cellHeight = 128;
export const pedestrianOriginY = 120 / cellHeight;

export function loadActorSprites(scene: Phaser.Scene) {
  scene.load.image(vanTexture, new URL("./assets/actors/van.webp", import.meta.url).href);
  scene.load.spritesheet(pedestrianTexture, new URL("./assets/actors/ded-moroz.webp", import.meta.url).href, {
    frameWidth: cellWidth, frameHeight: cellHeight,
  });
}

export function prepareVanSprite(scene: Phaser.Scene) {
  if (!scene.textures.exists(vanTexture)) return;
  const van = scene.textures.get(vanTexture);
  if (van.has("front-left")) return;
  van.add("front-left", 0, 45, 80, 303, 264);
  van.add("front-right", 0, 423, 80, 303, 264);
  van.add("rear-right", 0, 45, 466, 303, 234);
  van.add("rear-left", 0, 423, 466, 303, 234);
}

export function vanFrame(heading: number) {
  const x = Math.cos(heading);
  const y = Math.sin(heading);
  if (Math.abs(x) > Math.abs(y)) return x > 0 ? "front-right" : "rear-left";
  return y > 0 ? "front-left" : "rear-right";
}

const walkCycle = [1, 2, 3, 0];
const waveCycle = [1, 2, 3, 2];

export function pedestrianFrame(entity: Pedestrian, now: number) {
  const direction = vanFrame(entity.heading);
  // The atlas faces down-right from the front and up-left from the back.
  const front = direction.startsWith("front");
  const row = front ? 0 : 2;
  const flipX = front ? direction === "front-left" : direction === "rear-right";
  const { gesture, travel } = entity;
  if (gesture && gesture.startsAt <= now && now < gesture.endsAt) {
    const step = Math.floor((now - gesture.startsAt) / 160);
    return { frame: (row + 1) * 4 + waveCycle[step % waveCycle.length], flipX };
  }
  if (travel.status === "moving" && travel.section.startsAt <= now && now < travel.section.endsAt) {
    const step = Math.floor((now - travel.section.startsAt) / 125);
    return { frame: row * 4 + walkCycle[step % walkCycle.length], flipX };
  }
  return { frame: row * 4, flipX };
}
