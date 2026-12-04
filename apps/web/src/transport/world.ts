import {
  accessSessionPath, playerCommandResultSchema, playerSessionPath, sessionPath, snapshotRequestSchema,
  worldId, worldMessageSchema, worldStreamPath,
} from "@sbs/contracts";
import type { PlayerCommand, PlayerCommandResult, WorldSnapshot } from "@sbs/contracts";

export type Connection = "connecting" | "online" | "recovering" | "reconnecting";
type WithoutCommandId<Command> = Command extends { commandId: string } ? Omit<Command, "commandId"> : never;
export type PlayerAction = WithoutCommandId<PlayerCommand>;

export interface SyncedQuarter {
  snapshot: WorldSnapshot;
  serverTimeOffset: number;
}

export function checkSession(signal: AbortSignal) {
  return fetch(accessSessionPath, { signal, cache: "no-store" });
}

export function startSession(credential: string, player = false) {
  return fetch(player ? playerSessionPath : sessionPath, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(player ? { code: credential } : { key: credential }),
  });
}

export function watchWorld(
  setConnection: (connection: Connection) => void,
  show: (quarter: SyncedQuarter) => void,
  onSessionExpired: () => void,
  showResult: (result: PlayerCommandResult) => void,
) {
  let socket: WebSocket;
  let retry: number;
  let ready = false;
  const abort = new AbortController();
  const outstanding = new Map<string, PlayerCommand>();

  function connect() {
    const url = new URL(worldStreamPath, window.location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const current = new WebSocket(url);
    socket = current;
    let world: WorldSnapshot | undefined;
    let serverTimeOffset = 0;
    let waitingForSnapshot = true;

    current.onmessage = (event: MessageEvent<string>) => {
      if (abort.signal.aborted) return;
      let payload: unknown;
      try {
        payload = JSON.parse(event.data);
      } catch {
        return;
      }

      const reply = playerCommandResultSchema.safeParse(payload);
      if (reply.success) {
        outstanding.delete(reply.data.commandId);
        showResult(reply.data);
        return;
      }
      const result = worldMessageSchema.safeParse(payload);
      if (!result.success || result.data.worldId !== worldId) return;
      const message = result.data;
      if (message.type === "snapshot") {
        world = message;
        waitingForSnapshot = false;
        ready = true;
        serverTimeOffset = message.serverTime - performance.now();
        show({ snapshot: world, serverTimeOffset });
        setConnection("online");
        if (world.self) {
          for (const command of outstanding.values()) current.send(JSON.stringify(command));
        }
        return;
      }

      if (!world || waitingForSnapshot || message.revision <= world.revision) return;
      if (message.revision !== world.revision + 1) {
        waitingForSnapshot = true;
        ready = false;
        setConnection("recovering");
        current.send(JSON.stringify(snapshotRequestSchema.parse({ type: "requestSnapshot" })));
        return;
      }

      if (message.type === "engineersChanged") {
        world = {
          ...world, revision: message.revision,
          engineers: message.engineers, roadEvents: message.roadEvents, self: message.self,
          bank: message.bank ?? world.bank,
        };
      } else {
        const entities = new Map(world.entities.map((entity) => [entity.id, entity]));
        for (const entity of message.type === "entityChanged" ? [message.entity] : message.entities) {
          entities.set(entity.id, entity);
        }
        world = {
          ...world,
          revision: message.revision,
          entities: [...entities.values()],
          closedEdges: message.type === "trafficChanged"
            ? [...world.closedEdges, ...message.closedEdges]
            : world.closedEdges,
        };
      }
      show({ snapshot: world, serverTimeOffset });
    };

    current.onclose = () => {
      if (abort.signal.aborted) return;
      ready = false;
      setConnection("reconnecting");
      retry = window.setTimeout(async () => {
        const session = await checkSession(abort.signal).catch(() => undefined);
        if (abort.signal.aborted) return;
        if (session?.status === 401) {
          onSessionExpired();
          return;
        }
        connect();
      }, 750);
    };
  }

  connect();

  return {
    send(action: PlayerAction) {
      if (!ready || socket.readyState !== WebSocket.OPEN) return;
      const command = { ...action, commandId: crypto.randomUUID() };
      outstanding.set(command.commandId, command);
      socket.send(JSON.stringify(command));
    },

    stop() {
      abort.abort();
      window.clearTimeout(retry);
      socket.onclose = null;
      socket.onmessage = null;
      socket.close();
    },
  };
}
