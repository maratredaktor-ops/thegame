import { readFile } from "node:fs/promises";
import { mapPointSchema, pedestrianSignalSchema } from "@sbs/contracts";
import type { MapPoint, Quarter } from "@sbs/contracts";
import { z } from "zod";
import { participantSpawn } from "./pilot-participants";
import type { PilotParticipant } from "./pilot-participants";

const id = z.string().min(1).max(100);
const nodeSchema = mapPointSchema.extend({ id, label: z.string().min(1) });
const edgeSchema = z.object({
  id,
  from: id,
  to: id,
  durationSeconds: z.number().int().positive(),
  geometry: z.array(mapPointSchema).min(2),
});
const graphSchema = z.object({ nodes: z.array(nodeSchema) });
const roadSchema = graphSchema.extend({
  edges: z.array(edgeSchema.extend({ closable: z.boolean() })),
});
const pedestrianGraphSchema = graphSchema.extend({
  edges: z.array(edgeSchema.extend({ signalId: id.optional() })),
  signals: z.array(pedestrianSignalSchema.omit({ kind: true, startsAt: true })),
  initialPedestrians: z.array(z.object({ id, catalogId: id, nodeId: id })),
});

const catalogEntry = z.object({ id, label: z.string().min(1) });
const catalogSchema = z.array(z.discriminatedUnion("kind", [
  catalogEntry.extend({ kind: z.enum(["van", "barrier"]) }),
  catalogEntry.extend({
    kind: z.literal("pedestrian"),
    arrivalGesture: z.object({
      kind: z.literal("wave"), targetId: id, durationSeconds: z.number().int().positive(),
    }).optional(),
  }),
]));

export type NavigationNode = z.infer<typeof nodeSchema>;
export type NavigationEdge = z.infer<typeof edgeSchema> & { signalId?: string };
export type PedestrianProfile = Extract<z.infer<typeof catalogSchema>[number], { kind: "pedestrian" }>;

export interface NavigationGraph<Edge extends NavigationEdge = NavigationEdge> {
  nodes: Map<string, NavigationNode>;
  edges: Map<string, Edge>;
  outgoing: Map<string, Edge[]>;
}

function uniqueById<Item extends { id: string }>(items: Item[]) {
  const indexed = new Map<string, Item>();
  for (const item of items) {
    if (indexed.has(item.id)) throw new Error("Повтор идентификатора: " + item.id);
    indexed.set(item.id, item);
  }
  return indexed;
}

function indexGraph<Edge extends NavigationEdge>(
  graph: { nodes: NavigationNode[]; edges: Edge[] },
  outside: (point: MapPoint) => boolean,
): NavigationGraph<Edge> {
  const nodes = uniqueById(graph.nodes);
  const edges = uniqueById(graph.edges);
  const outgoing = new Map<string, Edge[]>();

  for (const node of nodes.values()) {
    if (outside(node)) throw new Error("Узел за пределами карты: " + node.id);
  }

  for (const edge of edges.values()) {
    const from = nodes.get(edge.from);
    const to = nodes.get(edge.to);
    const first = edge.geometry[0];
    const last = edge.geometry[edge.geometry.length - 1];
    if (!from || !to || from === to ||
        first.x !== from.x || first.y !== from.y || last.x !== to.x || last.y !== to.y ||
        edge.geometry.some(outside) ||
        edge.geometry.some((point, index) => {
          const previous = edge.geometry[index - 1];
          return previous && previous.x === point.x && previous.y === point.y;
        })) {
      throw new Error("Некорректная геометрия участка: " + edge.id);
    }
    const group = outgoing.get(edge.from) ?? [];
    group.push(edge);
    outgoing.set(edge.from, group);
  }

  return { nodes, edges, outgoing };
}

export async function loadNavigationContent(size: Quarter["size"], participants: PilotParticipant[] = [], cityMap = false) {
  const folder = new URL("../../../../content/pilot/", import.meta.url);
  const [roadsJson, pedestrianJson, catalogJson] = await Promise.all([
    readFile(new URL("world/road-graph.json", folder), "utf8"),
    readFile(new URL("world/pedestrian-graph.json", folder), "utf8"),
    readFile(new URL("catalog/entities.json", folder), "utf8"),
  ]);
  const pedestrianData = pedestrianGraphSchema.parse(JSON.parse(pedestrianJson));
  const outside = (point: MapPoint) => point.x > size.width || point.y > size.depth;
  const roadData = roadSchema.parse(JSON.parse(roadsJson));
  if (cityMap) {
    const city = roadSchema.parse(JSON.parse(await readFile(new URL("city/roads.json", folder), "utf8")));
    roadData.nodes.push(...city.nodes);
    roadData.edges.push(...city.edges);
  }
  if (participants.length) {
    const target = roadData.nodes.find(({ id }) => id === "detour-corner");
    if (!target) throw new Error("На графе отсутствует северный выезд");
    for (const { id, label, x, y } of participants) {
      const spawn = participantSpawn(id);
      roadData.nodes.push({ id: spawn, label, x, y });
      roadData.edges.push({
        id: `edge-${spawn}`, from: spawn, to: target.id, durationSeconds: 6, closable: true,
        geometry: [{ x, y }, { x: target.x, y: target.y }],
      });
    }
  }
  const roads = indexGraph(roadData, outside);
  const pedestrians = indexGraph(pedestrianData, outside);
  const catalog = uniqueById(catalogSchema.parse(JSON.parse(catalogJson)));
  const signals = uniqueById(pedestrianData.signals);
  const initialPedestrians = uniqueById(pedestrianData.initialPedestrians);

  for (const signal of signals.values()) {
    if (outside(signal) || signal.phases.every((phase) => phase.allowPedestrians)) {
      throw new Error("Некорректный пешеходный светофор: " + signal.id);
    }
  }

  for (const edge of pedestrians.edges.values()) {
    if (!edge.signalId) continue;
    const signal = signals.get(edge.signalId);
    if (!signal?.phases.some((phase) => phase.allowPedestrians && phase.durationSeconds >= edge.durationSeconds)) {
      throw new Error("У перехода нет разрешающей фазы достаточной длины: " + edge.id);
    }
  }

  for (const entry of catalog.values()) {
    if (entry.kind === "pedestrian" && entry.arrivalGesture && !pedestrians.nodes.has(entry.arrivalGesture.targetId)) {
      throw new Error("Неизвестная точка назначения жеста: " + entry.arrivalGesture.targetId);
    }
  }

  const initial = [...initialPedestrians.values()].map(({ id, catalogId, nodeId }) => {
    const profile = catalog.get(catalogId);
    const node = pedestrians.nodes.get(nodeId);
    if (profile?.kind !== "pedestrian" || !node) throw new Error("Некорректный начальный пешеход: " + id);
    return { id, profile, node };
  });

  return { roads, pedestrians, catalog, signals, initial };
}

export type NavigationContent = Awaited<ReturnType<typeof loadNavigationContent>>;
