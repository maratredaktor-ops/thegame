import type { NavigationEdge, NavigationGraph } from "../../content/navigation";

export function findRoute<Edge extends NavigationEdge>(
  { nodes, outgoing }: NavigationGraph<Edge>,
  from: string,
  to: string,
  blocked: ReadonlySet<string>,
  edgeCost = (edge: Edge) => edge.durationSeconds,
): Edge[] | undefined {
  const unvisited = new Set(nodes.keys());
  const cost = new Map([[from, 0]]);
  const previous = new Map<string, Edge>();

  while (unvisited.size > 0) {
    let next: string | undefined;
    let shortest = Infinity;
    for (const node of unvisited) {
      const candidate = cost.get(node) ?? Infinity;
      if (candidate < shortest) {
        next = node;
        shortest = candidate;
      }
    }

    if (next === undefined) return undefined;
    if (next === to) {
      const route: Edge[] = [];
      let step = previous.get(to);
      while (step) {
        route.push(step);
        step = previous.get(step.from);
      }
      return route.reverse();
    }

    unvisited.delete(next);
    for (const edge of outgoing.get(next) ?? []) {
      if (blocked.has(edge.id) || !unvisited.has(edge.to)) continue;
      const duration = shortest + edgeCost(edge);
      if (duration < (cost.get(edge.to) ?? Infinity)) {
        cost.set(edge.to, duration);
        previous.set(edge.to, edge);
      }
    }
  }
}
