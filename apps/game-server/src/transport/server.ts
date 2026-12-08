import { randomUUID } from "node:crypto";
import cookie from "@fastify/cookie";
import websocket from "@fastify/websocket";
import {
  communicationCommandSchema, communicationsSubscribeSchema, journalPath, journalQuerySchema, reportsPath, voiceGrantPath, voiceGrantRequestSchema,
  accessSessionPath, createEntitySchema, entityCommandSchema, equipmentPath, invitationIssueSchema,
  invitationRedeemSchema, invitationsPath, playerCommandSchema, playerSessionPath,
  roadEventCommandSchema, roadEventsPath, sessionPath, sessionRequestSchema, snapshotRequestSchema,
  worldId, worldStreamPath,
} from "@sbs/contracts";
import type { JournalEntry, PlayerCommand } from "@sbs/contracts";
import Fastify from "fastify";
import type { FastifyReply, FastifyRequest, HookHandlerDoneFunction } from "fastify";
import type WebSocket from "ws";
import { loadEngineerPilot, resetEquipmentSchema } from "../content/engineer-trip";
import { loadNavigationContent } from "../content/navigation";
import { loadPilotParticipants } from "../content/pilot-participants";
import { loadQuarter } from "../content/quarter";
import { loadVoiceZones } from "../content/voice-zones";
import { createMediaRooms } from "../modules/communications/livekit";
import type { MediaConfig } from "../modules/communications/livekit";
import { createCommunications } from "../modules/communications/service";
import { createInvitations } from "../modules/access/invitations";
import type { PlayerSession } from "../modules/access/invitations";
import { createOrganizerAccess } from "../modules/access/organizer";
import { createQuarter } from "../modules/world/quarter";
import { createJournal } from "../modules/world/journal";
import type { OrganizerCommand, WorldUpdate } from "../modules/world/quarter";

const sessionCookie = "sbs_session";

export async function buildServer(
  organizerKey: string, logger = false, trustLocalProxy = false, mediaConfig?: MediaConfig,
  { pilotAcceptance = false, cityMap = false, liveGame }: {
    pilotAcceptance?: boolean; cityMap?: boolean; liveGame?: { atmFaultIntervalMs: number };
  } = {},
) {
  const organizer = createOrganizerAccess(organizerKey);
  const quarter = await loadQuarter(cityMap);
  const participants = pilotAcceptance ? await loadPilotParticipants() : [];
  const navigation = await loadNavigationContent(quarter.size, participants, cityMap);
  const pilot = await loadEngineerPilot(navigation, participants, cityMap);
  const { locations } = pilot;
  const equipmentIds = new Set(locations.flatMap((location) => location.kind === "bank" ? [location.atm.id] : []));
  if (locations.some((location) =>
    !quarter.entities.some((entity) => entity.id === location.mapEntityId && entity.kind === (location.kind === "parking" ? "gate" : "building")))) {
    throw new Error("Локация отсутствует на карте");
  }
  const invites = createInvitations(pilot.engineers);
  const journal = createJournal();
  const activeSessions = new Map<string, string>();
  const seenConnections = new Set<string>();
  const world = createQuarter(quarter, navigation, Date.now(), pilot, ({ playerId, tripId, locationId, at }) => {
    const sessionId = activeSessions.get(playerId);
    if (sessionId) journal.record({ type: "travel.arrived", at, playerId, sessionId, tripId, objectId: locationId, result: "ok" });
  }, liveGame);
  const app = Fastify({ logger, trustProxy: trustLocalProxy ? "127.0.0.1" : false });
  const listeners = new Map<WebSocket, { token: string; playerId?: string; sessionId?: string; commsLink?: string }>();
  const commsSockets = new Map<string, WebSocket>();
  const voiceZone = await loadVoiceZones(quarter.size, cityMap);
  const media = mediaConfig && createMediaRooms(mediaConfig, () => app.log.warn("Не удалось закрыть комнату LiveKit"));
  const communications = createCommunications({
    audioConfigured: !!media,
    canEnter: (playerId, now) => !!world.communicationsPosition(playerId, now, true)?.location,
    locate(playerId, now, inside) {
      const position = world.communicationsPosition(playerId, now, inside);
      return position?.pose ? voiceZone(position.pose) : position?.location;
    },
    publish(_playerId, link, payload) {
      const socket = commsSockets.get(link);
      if (socket && socket.readyState === socket.OPEN) socket.send(JSON.stringify(payload));
    },
    retire(room) { void media?.retire(room); },
    onCallActivity: journal.record,
  });

  await app.register(cookie);
  await app.register(websocket, { options: { maxPayload: 4096 } });

  let timer: ReturnType<typeof setTimeout> | undefined;
  let closing = false;
  app.addHook("preClose", async () => {
    closing = true;
    clearTimeout(timer);
    await media?.close();
  });

  function broadcast(change: WorldUpdate) {
    for (const [socket, listener] of listeners) {
      if (socket.readyState !== socket.OPEN) continue;
      if (!hasAccess(listener.token, Date.now())) {
        socket.close(1008, "session_expired");
        continue;
      }
      if (change.type === "engineersChanged") {
        const { privateViews, ...publicChange } = change;
        const self = listener.playerId ? privateViews.get(listener.playerId) : undefined;
        socket.send(JSON.stringify({ ...publicChange, self }));
      } else {
        socket.send(JSON.stringify(change));
      }
    }
  }

  function hasConnection(sessionId: string) {
    return [...listeners.values()].some((listener) => listener.sessionId === sessionId);
  }

  function removeListener(socket: WebSocket) {
    const listener = listeners.get(socket);
    listeners.delete(socket);
    const at = Date.now();
    if (listener?.sessionId && listener.playerId && !hasConnection(listener.sessionId)) {
      journal.record({
        type: "session.disconnected", at, sessionId: listener.sessionId, playerId: listener.playerId, result: "closed",
      });
      if (liveGame && !closing && ![...listeners.values()].some(({ playerId }) => playerId === listener.playerId)) {
        const left = world.deactivateEngineer(listener.playerId);
        if (left) broadcast(left);
      }
    }
    if (listener?.commsLink && listener.playerId) {
      commsSockets.delete(listener.commsLink);
      communications.disconnect(listener.playerId, listener.commsLink, at);
    }
  }

  function disconnect(token: string) {
    for (const [socket, listener] of listeners) {
      if (listener.token !== token) continue;
      removeListener(socket);
      socket.close(1008, "session_expired");
    }
  }

  function advance(now: number) {
    for (const session of invites.expire(now)) {
      disconnect(session.token);
      communications.expire(session.playerId, session.id, now);
      activeSessions.delete(session.playerId);
      seenConnections.delete(session.id);
      const left = world.deactivateEngineer(session.playerId);
      if (left) broadcast(left);
    }
    world.advance(now).forEach(broadcast);
    communications.advance(now);
  }

  function scheduleTransition() {
    clearTimeout(timer);
    if (closing) return;
    const communicationTick = communications.needsUpdates() ? Date.now() + 350 : Infinity;
    const deadline = Math.min(world.nextTransitionAt() ?? Infinity, invites.nextExpiry(), communicationTick);
    if (!Number.isFinite(deadline)) return;
    timer = setTimeout(() => {
      advance(Date.now());
      scheduleTransition();
    }, Math.max(0, deadline - Date.now()));
    timer.unref();
  }

  function setCookie(request: FastifyRequest, reply: FastifyReply, token: string, maxAge?: number) {
    reply.setCookie(sessionCookie, token, {
      path: "/api/v1", httpOnly: true, sameSite: "strict", secure: request.protocol === "https", maxAge,
    });
  }

  function hasAccess(token: string | undefined, now: number) {
    return organizer.hasSession(token) || !!invites.lookup(token, now);
  }

  app.get(accessSessionPath, (request, reply) => {
    if (!hasAccess(request.cookies[sessionCookie], Date.now())) {
      return reply.code(401).send({ error: "session_required" });
    }
    return reply.code(204).send();
  });

  app.get(sessionPath, (request, reply) => {
    if (!organizer.hasSession(request.cookies[sessionCookie])) {
      return reply.code(401).send({ error: "session_required" });
    }
    return reply.code(204).send();
  });

  app.post(sessionPath, (request, reply) => {
    const body = sessionRequestSchema.safeParse(request.body);
    if (!body.success || !organizer.acceptsKey(body.data.key)) {
      return reply.code(401).send({ error: "organizer_key_required" });
    }
    if (!organizer.hasSession(request.cookies[sessionCookie])) {
      setCookie(request, reply, organizer.createSession());
    }
    return reply.code(204).send();
  });

  app.post(playerSessionPath, (request, reply) => {
    const body = invitationRedeemSchema.safeParse(request.body);
    const now = Date.now();
    advance(now);
    const redeemed = body.success ? invites.redeem(body.data.code, request.cookies[sessionCookie], now) : undefined;
    if (!redeemed) return reply.code(401).send({ error: "invitation_invalid" });

    if (redeemed.revokedToken) disconnect(redeemed.revokedToken);
    const { id: sessionId, playerId } = redeemed.session;
    activeSessions.set(playerId, sessionId);
    journal.record({ type: "session.signedIn", at: now, sessionId, playerId, result: "ok" });
    if (!liveGame) {
      const joined = world.activateEngineer(playerId);
      if (joined) broadcast(joined);
    }
    setCookie(request, reply, redeemed.session.token, Math.ceil((redeemed.session.expiresAt - now) / 1000));
    scheduleTransition();
    return reply.code(204).send();
  });

  function executePlayerCommand(session: PlayerSession, command: PlayerCommand, at: number) {
    const cached = session.results.get(command.commandId);
    if (cached) return cached;

    const { id: sessionId, playerId } = session;
    const context = { at, sessionId, playerId, commandId: command.commandId };
    const equipment = command.type === "action.request";
    const inventory = command.type === "inventory.collect" || command.type === "inventory.deliver";
    const attempt = equipment ? {
      action: command.action, objectId: equipmentIds.has(command.equipmentId) ? command.equipmentId : undefined,
    } : inventory ? {
      action: command.type, objectId: locations.find(({ id }) => id === command.locationId)?.id,
    } : command.type === "location.action" ? {
      action: command.action, objectId: locations.find(({ id }) => id === command.locationId)?.id,
    } : undefined;
    if (attempt) journal.record({ ...context, ...attempt, type: "action.attempted", result: "received" });

    const { reply, change } = world.executePlayer(playerId, command, at);
    session.results.set(command.commandId, reply);

    if (attempt) {
      let type: JournalEntry["type"];
      if (!reply.ok) type = "action.rejected";
      else if (command.type === "inventory.collect") type = "inventory.collected";
      else if (command.type === "inventory.deliver") type = "inventory.delivered";
      else if (equipment && command.action === "runSelfTest" && change) type = "equipment.restored";
      else type = change ? "action.applied" : "action.completed";
      journal.record({ ...context, ...attempt, type, result: reply.error ?? "ok", revision: reply.revision });
    } else if (reply.ok && (command.type === "route.confirm" || command.type === "route.detour.confirm")) {
      journal.record({
        ...context, ...world.tripDetails(playerId), result: "ok", revision: reply.revision,
        type: command.type === "route.confirm" ? "travel.started" : "travel.rerouted",
      });
    }

    if (change) broadcast(change);
    return reply;
  }

  app.get(worldStreamPath, {
    websocket: true,
    preValidation(request, reply, done) {
      const origin = request.headers.origin;
      if (origin && origin !== request.protocol + "://" + request.host) {
        void reply.code(403).send({ error: "origin_not_allowed" });
        return;
      }
      if (!hasAccess(request.cookies[sessionCookie], Date.now())) {
        void reply.code(401).send({ error: "session_required" });
        return;
      }
      done();
    },
  }, (socket, request) => {
    const token = request.cookies[sessionCookie];
    if (!token || !hasAccess(token, Date.now())) {
      socket.close(1008, "session_expired");
      return;
    }

    const player = invites.lookup(token, Date.now());
    const playerId = player?.playerId;
    const sendSnapshot = (now: number) => socket.send(JSON.stringify(world.snapshot(now, playerId)));
    socket.on("close", () => { removeListener(socket); scheduleTransition(); });
    socket.on("error", (error) => request.log.debug({ err: error }, "WebSocket закрыт"));
    socket.on("message", (payload, isBinary) => {
      if (isBinary) return;
      const now = Date.now();
      if (!hasAccess(token, now)) {
        disconnect(token);
        return;
      }
      let message: unknown;
      try {
        message = JSON.parse(payload.toString());
      } catch {
        return;
      }
      advance(now);
      if (snapshotRequestSchema.safeParse(message).success) {
        sendSnapshot(now);
      } else {
        const session = invites.lookup(token, now);
        const listener = listeners.get(socket);
        if (session && listener && communicationsSubscribeSchema.safeParse(message).success) {
          listener.commsLink ??= randomUUID();
          commsSockets.set(listener.commsLink, socket);
          communications.connect(session.playerId, session.id, listener.commsLink, now);
          scheduleTransition();
          return;
        }
        const communication = communicationCommandSchema.safeParse(message);
        if (session && listener?.commsLink && communication.success) {
          socket.send(JSON.stringify(communications.execute(session.playerId, listener.commsLink, communication.data, now)));
          scheduleTransition();
          return;
        }
        const command = playerCommandSchema.safeParse(message);
        if (session && command.success) {
          socket.send(JSON.stringify(executePlayerCommand(session, command.data, now)));
        }
      }
      scheduleTransition();
    });

    const now = Date.now();
    advance(now);
    if (liveGame && playerId) {
      const joined = world.activateEngineer(playerId);
      if (joined) broadcast(joined);
    }
    sendSnapshot(now);
    if (player && !hasConnection(player.id)) {
      journal.record({
        type: seenConnections.has(player.id) ? "session.reconnected" : "session.connected",
        at: now, sessionId: player.id, playerId: player.playerId, result: "ok",
      });
      seenConnections.add(player.id);
    }
    listeners.set(socket, { token, playerId, sessionId: player?.id });
    scheduleTransition();
  });

  function organizerAuthorized(request: FastifyRequest) {
    const authorization = request.headers.authorization;
    return authorization?.startsWith("Bearer ") && organizer.acceptsKey(authorization.slice("Bearer ".length));
  }

  app.post(voiceGrantPath, async (request, reply) => {
    const origin = request.headers.origin;
    if (origin && origin !== request.protocol + "://" + request.host) {
      return reply.code(403).send({ error: "origin_not_allowed" });
    }
    const token = request.cookies[sessionCookie];
    const session = invites.lookup(token, Date.now());
    if (!session) return reply.code(401).send({ error: "session_required" });
    const parsed = voiceGrantRequestSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid_voice_request" });
    if (!media) return reply.code(503).send({ error: "audio_unavailable" });
    const { room } = parsed.data;
    const allowed = () => !closing && invites.lookup(token, Date.now())?.id === session.id &&
      communications.allowsRoom(session.playerId, session.id, room);
    advance(Date.now());
    if (!allowed()) return reply.code(403).send({ error: "room_unavailable" });
    try {
      const grant = await media.issue(room, session.playerId, allowed);
      if (!grant || !allowed()) return reply.code(403).send({ error: "room_unavailable" });
      return reply.header("Cache-Control", "no-store").send(grant);
    } catch {
      return reply.code(503).send({ error: "audio_unavailable" });
    }
  });

  app.get(journalPath, (request, reply) => {
    if (!organizerAuthorized(request)) return reply.code(401).send({ error: "organizer_key_required" });
    const query = journalQuerySchema.safeParse(request.query);
    if (!query.success) return reply.code(400).send({ error: "invalid_journal_query" });
    return reply.header("Cache-Control", "no-store").send({ events: journal.read(query.data.sessionId) });
  });

  app.get(reportsPath, (request, reply) => {
    if (!organizerAuthorized(request)) return reply.code(401).send({ error: "organizer_key_required" });
    return reply.header("Cache-Control", "no-store").send({ reports: communications.reports() });
  });

  app.post(invitationsPath, (request, reply) => {
    if (!organizerAuthorized(request)) return reply.code(401).send({ error: "organizer_key_required" });
    const data = invitationIssueSchema.safeParse(request.body);
    if (!data.success) return reply.code(400).send({ error: "invalid_invitation_request" });
    const result = invites.issue(data.data.playerId, Date.now());
    if (!result) return reply.code(404).send({ error: "player_not_found" });
    reply.header("Cache-Control", "no-store");
    scheduleTransition();
    return reply.code(201).send(result);
  });

  function requireOrganizer(
    request: FastifyRequest<{ Params: { worldId: string } }>,
    reply: FastifyReply,
    done: HookHandlerDoneFunction,
  ) {
    if (!organizerAuthorized(request)) {
      void reply.code(401).send({ error: "organizer_key_required" });
      return;
    }
    if (request.params.worldId !== worldId) {
      void reply.code(404).send({ error: "world_not_found" });
      return;
    }
    done();
  }

  function execute(command: OrganizerCommand, reply: FastifyReply) {
    const now = Date.now();
    advance(now);
    const result = world.execute(command, now);
    if (result.change) broadcast(result.change);
    if (result.followup) broadcast(result.followup);
    scheduleTransition();
    return reply.code(result.reply.status).send(result.reply.body);
  }

  app.post<{ Params: { worldId: string } }>(
    "/api/v1/worlds/:worldId/entities",
    { preValidation: requireOrganizer },
    (request, reply) => {
      const command = createEntitySchema.safeParse(request.body);
      if (!command.success) return reply.code(400).send({ error: "invalid_command" });
      return execute(command.data, reply);
    },
  );

  app.post<{ Params: { worldId: string; entityId: string } }>(
    "/api/v1/worlds/:worldId/entities/:entityId/commands",
    { preValidation: requireOrganizer },
    (request, reply) => {
      const command = entityCommandSchema.safeParse(request.body);
      if (!command.success) return reply.code(400).send({ error: "invalid_command" });
      return execute({ ...command.data, entityId: request.params.entityId }, reply);
    },
  );

  app.post(equipmentPath, (request, reply) => {
    if (!organizerAuthorized(request)) return reply.code(401).send({ error: "organizer_key_required" });
    const command = resetEquipmentSchema.safeParse(request.body);
    if (!command.success) return reply.code(400).send({ error: "invalid_command" });
    return execute(command.data, reply);
  });

  app.post(roadEventsPath, (request, reply) => {
    if (!organizerAuthorized(request)) return reply.code(401).send({ error: "organizer_key_required" });
    const command = roadEventCommandSchema.safeParse(request.body);
    if (!command.success) return reply.code(400).send({ error: "invalid_command" });
    return execute(command.data, reply);
  });

  app.addHook("onReady", async () => { scheduleTransition(); });
  return app;
}
