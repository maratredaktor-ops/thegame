import cookie from "@fastify/cookie";
import websocket from "@fastify/websocket";
import {
  accessSessionPath, createEntitySchema, entityCommandSchema, equipmentPath, invitationIssueSchema,
  invitationRedeemSchema, invitationsPath, playerCommandSchema, playerSessionPath,
  roadEventCommandSchema, roadEventsPath, sessionPath, sessionRequestSchema, snapshotRequestSchema,
  worldId, worldStreamPath,
} from "@sbs/contracts";
import Fastify from "fastify";
import type { FastifyReply, FastifyRequest, HookHandlerDoneFunction } from "fastify";
import type WebSocket from "ws";
import { loadEngineerPilot, resetEquipmentSchema } from "../content/engineer-trip";
import { loadNavigationContent } from "../content/navigation";
import { loadQuarter } from "../content/quarter";
import { createInvitations } from "../modules/access/invitations";
import { createOrganizerAccess } from "../modules/access/organizer";
import { createQuarter } from "../modules/world/quarter";
import type { OrganizerCommand, WorldUpdate } from "../modules/world/quarter";

const sessionCookie = "sbs_session";

export async function buildServer(organizerKey: string, logger = false, trustLocalProxy = false) {
  const organizer = createOrganizerAccess(organizerKey);
  const quarter = await loadQuarter();
  const navigation = await loadNavigationContent(quarter.size);
  const pilot = await loadEngineerPilot(navigation);
  if (!quarter.entities.some((entity) => entity.id === pilot.bank.mapEntityId && entity.kind === "building")) {
    throw new Error("Отделение отсутствует на карте");
  }
  const invites = createInvitations(pilot.engineers);
  const world = createQuarter(quarter, navigation, Date.now(), pilot);
  const app = Fastify({ logger, trustProxy: trustLocalProxy ? "127.0.0.1" : false });
  const listeners = new Map<WebSocket, { token: string; playerId?: string }>();

  await app.register(cookie);
  await app.register(websocket, { options: { maxPayload: 4096 } });

  let timer: ReturnType<typeof setTimeout> | undefined;
  app.addHook("preClose", async () => clearTimeout(timer));

  function broadcast(change: WorldUpdate) {
    for (const [socket, listener] of listeners) {
      if (socket.readyState !== socket.OPEN) continue;
      if (!hasAccess(listener.token, Date.now())) {
        disconnect(listener.token);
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

  function disconnect(token: string) {
    for (const [socket, listener] of listeners) {
      if (listener.token !== token) continue;
      listeners.delete(socket);
      socket.close(1008, "session_expired");
    }
  }

  function advance(now: number) {
    for (const session of invites.expire(now)) {
      disconnect(session.token);
      const left = world.deactivateEngineer(session.playerId);
      if (left) broadcast(left);
    }
    world.advance(now).forEach(broadcast);
  }

  function scheduleTransition() {
    clearTimeout(timer);
    const deadline = Math.min(world.nextTransitionAt() ?? Infinity, invites.nextExpiry());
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
    const joined = world.activateEngineer(redeemed.session.playerId);
    if (joined) broadcast(joined);
    setCookie(request, reply, redeemed.session.token, Math.ceil((redeemed.session.expiresAt - now) / 1000));
    scheduleTransition();
    return reply.code(204).send();
  });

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

    const playerId = invites.lookup(token, Date.now())?.playerId;
    const sendSnapshot = (now: number) => socket.send(JSON.stringify(world.snapshot(now, playerId)));
    socket.on("close", () => listeners.delete(socket));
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
        const command = playerCommandSchema.safeParse(message);
        if (session && command.success) {
          let result = session.results.get(command.data.commandId);
          if (!result) {
            const { reply, change } = world.executePlayer(session.playerId, command.data, now);
            result = reply;
            session.results.set(command.data.commandId, reply);
            if (change) broadcast(change);
          }
          socket.send(JSON.stringify(result));
        }
      }
      scheduleTransition();
    });

    const now = Date.now();
    advance(now);
    sendSnapshot(now);
    listeners.set(socket, { token, playerId });
    scheduleTransition();
  });

  function organizerAuthorized(request: FastifyRequest) {
    const authorization = request.headers.authorization;
    return authorization?.startsWith("Bearer ") && organizer.acceptsKey(authorization.slice("Bearer ".length));
  }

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

  return app;
}
