import {
  communicationsStateSchema, communicationResultSchema,
  accessSessionPath, adminSessionPath, gameEntryPath, playerCommandResultSchema, playerSessionPath, sessionPath, snapshotRequestSchema,
  worldId, worldMessageSchema, worldStreamPath,
} from "@sbs/contracts";
import type { AtmStatus, CommunicationCommand, CommunicationResult, CommunicationsState, PlayerCommand, PlayerCommandResult, WorldSnapshot } from "@sbs/contracts";

export type Connection = "connecting" | "online" | "recovering" | "reconnecting";
export type EntryMode = "engineer" | "admin" | "pilot";
type WithoutCommandId<Command> = Command extends { commandId: string } ? Omit<Command, "commandId"> : never;
export type PlayerAction = WithoutCommandId<PlayerCommand>;
export type CommunicationAction = WithoutCommandId<CommunicationCommand>;

export interface SyncedQuarter {
  snapshot: WorldSnapshot;
  serverTimeOffset: number;
}

export interface AtmStatusChange {
  bankId: string;
  status: AtmStatus;
}

function banksIn(world: WorldSnapshot) {
  return world.locations?.filter((location) => location.kind === "bank") ?? (world.bank ? [world.bank] : []);
}

export function checkSession(signal: AbortSignal, mode: EntryMode) {
  const path = mode === "admin" ? adminSessionPath : mode === "engineer" ? gameEntryPath : accessSessionPath;
  return fetch(path, { signal, cache: "no-store" });
}

export function enterGame(name: string, city: string) {
  return fetch(gameEntryPath, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, city }),
  });
}

export function startSession(credential: string, player = false) {
  return fetch(player ? playerSessionPath : sessionPath, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(player ? { code: credential } : { key: credential }),
  });
}

export function startAdminSession(login: string, password: string) {
  return fetch(adminSessionPath, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ login, password }),
  });
}

export function endAdminSession() {
  return fetch(adminSessionPath, { method: "DELETE" });
}

export function endPlayerSession() {
  return fetch(playerSessionPath, { method: "DELETE" });
}

export function setLampState(entityId: string, lit: boolean) {
  return fetch(`/api/v1/worlds/${worldId}/entities/${encodeURIComponent(entityId)}/commands`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ commandId: crypto.randomUUID(), type: "setState", lit }),
  });
}

export function watchWorld(
  setConnection: (connection: Connection) => void,
  show: (quarter: SyncedQuarter) => void,
  onSessionExpired: () => void,
  showResult: (result: PlayerCommandResult) => void,
  showCommunications: (state: CommunicationsState | undefined) => void,
  showCommunicationResult: (result: CommunicationResult) => void,
  showAtmChanges: (changes: AtmStatusChange[], revision: number) => void,
  mode: EntryMode,
) {
  let socket: WebSocket;
  let retry: number;
  let ready = false;
  const abort = new AbortController();
  const outstanding = new Map<string, PlayerCommand>();
  const pendingCommunications = new Map<string, CommunicationCommand>();

  function connect() {
    const url = new URL(worldStreamPath, window.location.href);
    if (mode === "admin") url.searchParams.set("admin", "1");
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const current = new WebSocket(url);
    socket = current;
    let world: WorldSnapshot | undefined;
    let serverTimeOffset = 0;
    let waitingForSnapshot = true;
    let communicationsConnected = false;

    current.onmessage = (event: MessageEvent<string>) => {
      if (abort.signal.aborted) return;
      let payload: unknown;
      try {
        payload = JSON.parse(event.data);
      } catch {
        return;
      }

      const communications = communicationsStateSchema.safeParse(payload);
      if (communications.success) {
        showCommunications(communications.data);
        return;
      }
      const communicationResult = communicationResultSchema.safeParse(payload);
      if (communicationResult.success) {
        pendingCommunications.delete(communicationResult.data.commandId);
        showCommunicationResult(communicationResult.data);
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
          if (!communicationsConnected) {
            current.send(JSON.stringify({ type: "comms.subscribe" }));
            communicationsConnected = true;
            for (const command of pendingCommunications.values()) current.send(JSON.stringify(command));
          }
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
        const previousStatuses = new Map(banksIn(world).map((bank) => [bank.id, bank.atmStatus]));
        world = {
          ...world, revision: message.revision,
          engineers: message.engineers, roadEvents: message.roadEvents, self: message.self,
          bank: message.bank ?? world.bank,
          supplyLocations: message.supplyLocations ?? world.supplyLocations,
          locations: message.locations ?? world.locations,
        };
        const changes = banksIn(world)
          .filter((bank) => previousStatuses.has(bank.id) && previousStatuses.get(bank.id) !== bank.atmStatus)
          .map(({ id: bankId, atmStatus: status }) => ({ bankId, status }));
        if (changes.length) showAtmChanges(changes, message.revision);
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
      showCommunications(undefined);
      setConnection("reconnecting");
      retry = window.setTimeout(async () => {
        const session = await checkSession(abort.signal, mode).catch(() => undefined);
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

    communicate(action: CommunicationAction) {
      if (!ready || socket.readyState !== WebSocket.OPEN) return;
      const command = { ...action, commandId: crypto.randomUUID() };
      if (command.type === "chat.direct" || command.type === "chat.local" ||
          command.type === "voice.mute" || command.type === "comms.report") {
        pendingCommunications.set(command.commandId, command);
      }
      socket.send(JSON.stringify(command));
      return command.commandId;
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
