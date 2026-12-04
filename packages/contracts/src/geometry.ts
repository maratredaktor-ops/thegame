export interface MapPoint {
  x: number;
  y: number;
}

export function samplePolyline(geometry: readonly MapPoint[], progress: number) {
  const segments = geometry.slice(1).map((end, index) => {
    const start = geometry[index];
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    return { start, dx, dy, length: Math.hypot(dx, dy) };
  });
  const length = segments.reduce((total, segment) => total + segment.length, 0);
  let remaining = length * Math.max(0, Math.min(1, progress));

  for (const segment of segments) {
    if (segment.length === 0) continue;
    if (progress < 1 && remaining < segment.length) {
      const fraction = remaining / segment.length;
      return {
        x: segment.start.x + segment.dx * fraction,
        y: segment.start.y + segment.dy * fraction,
        heading: Math.atan2(segment.dy, segment.dx),
      };
    }
    remaining -= segment.length;
  }

  const last = segments.at(-1);
  return { ...geometry[geometry.length - 1], heading: last ? Math.atan2(last.dy, last.dx) : 0 };
}
