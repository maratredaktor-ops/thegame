import type { Quarter } from "@sbs/contracts";

export type Point = { x: number; y: number };
export type Footprint = Point & { width: number; depth: number };

export const project = (x: number, y: number): Point => ({ x: (x - y) * 64, y: (x + y) * 32 });

export function mapFrame({ size, waterfront }: Pick<Quarter, "size" | "waterfront">) {
  const depth = size.depth + (waterfront ? waterfront.promenadeDepth + waterfront.riverDepth : 0);
  const center = project(size.width / 2, depth / 2);
  const diagonal = project(size.width, depth);
  return {
    center: { x: center.x, y: center.y - 28 },
    width: (size.width + depth) * 64 + 82,
    height: diagonal.y + (waterfront ? 161 : 105),
  };
}

export function corners({ x, y, width, depth }: Footprint, rise = 0) {
  return [
    project(x, y), project(x + width, y), project(x + width, y + depth), project(x, y + depth),
  ].map((point) => ({ x: point.x, y: point.y - rise }));
}
