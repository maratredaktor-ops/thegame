import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { PlayerCommandResult } from "@sbs/contracts";
import type { EngineerProfile } from "../../content/engineer-trip";

const inviteMs = 24 * 60 * 60 * 1000;
const sessionMs = 8 * 60 * 60 * 1000;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const secret = () => randomBytes(32).toString("base64url");

interface Invitation {
  playerId: string;
  expiresAt: number;
  sessionId?: string;
}

export interface PlayerSession {
  id: string;
  playerId: string;
  token: string;
  expiresAt: number;
  results: Map<string, PlayerCommandResult>;
}

export function createInvitations(profiles: EngineerProfile[]) {
  const players = new Set(profiles.map((profile) => profile.id));
  const invitations = new Map<string, Invitation>();
  const byPlayer = new Map<string, PlayerSession>();
  const byToken = new Map<string, PlayerSession>();

  return {
    issue(playerId: string, now: number) {
      if (!players.has(playerId)) return undefined;
      const code = secret();
      const expiresAt = now + inviteMs;
      invitations.set(hash(code), { playerId, expiresAt });
      return { code, expiresAt };
    },

    lookup(token: string | undefined, now: number) {
      const session = token && byToken.get(token);
      return session && session.expiresAt > now ? session : undefined;
    },

    redeem(code: string, currentToken: string | undefined, now: number) {
      const invite = invitations.get(hash(code));
      if (!invite || invite.expiresAt <= now) return undefined;
      let session = byPlayer.get(invite.playerId);
      if (invite.sessionId && (!session || session.id !== invite.sessionId || session.expiresAt <= now)) {
        return undefined;
      }

      let revokedToken: string | undefined;
      if (session && session.expiresAt > now) {
        if (session.token !== currentToken) {
          revokedToken = session.token;
          byToken.delete(session.token);
          session.token = secret();
        }
      } else {
        if (session) byToken.delete(session.token);
        session = {
          id: randomUUID(), playerId: invite.playerId, token: secret(),
          expiresAt: now + sessionMs, results: new Map(),
        };
        byPlayer.set(invite.playerId, session);
      }
      invite.sessionId = session.id;
      byToken.set(session.token, session);
      return { session, revokedToken };
    },

    nextExpiry() {
      let next = Infinity;
      for (const session of byPlayer.values()) next = Math.min(next, session.expiresAt);
      for (const invite of invitations.values()) next = Math.min(next, invite.expiresAt);
      return next;
    },

    expire(now: number) {
      const expired: PlayerSession[] = [];
      for (const session of byPlayer.values()) {
        if (session.expiresAt > now) continue;
        byPlayer.delete(session.playerId);
        byToken.delete(session.token);
        expired.push(session);
      }
      for (const [digest, invite] of invitations) {
        if (invite.expiresAt <= now) invitations.delete(digest);
      }
      return expired;
    },
  };
}
