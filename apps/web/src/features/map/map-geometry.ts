export type Point = { x: number; y: number };
export type Footprint = Point & { width: number; depth: number };

export const project = (x: number, y: number): Point => ({ x: (x - y) * 64, y: (x + y) * 32 });

export function corners({ x, y, width, depth }: Footprint, rise = 0) {
  return [
    project(x, y), project(x + width, y), project(x + width, y + depth), project(x, y + depth),
  ].map((point) => ({ x: point.x, y: point.y - rise }));
}
