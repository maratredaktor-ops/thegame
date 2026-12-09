import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { adminCredentialsSchema } from "@sbs/contracts";

export const adminSessionSeconds = 8 * 60 * 60;

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

export function createAdminAccess(login: string | undefined, password: string | undefined) {
  if (!login && !password) return undefined;
  const credentials = adminCredentialsSchema.safeParse({ login, password });
  if (!credentials.success || !credentials.data.password.trim()) {
    throw new Error("Задайте ADMIN_LOGIN и ADMIN_PASSWORD для входа администратора");
  }

  const loginDigest = digest(credentials.data.login);
  const passwordDigest = digest(credentials.data.password);
  const sessions = new Map<string, number>();

  return {
    accepts(candidate: { login: string; password: string }) {
      const loginMatches = timingSafeEqual(loginDigest, digest(candidate.login));
      const passwordMatches = timingSafeEqual(passwordDigest, digest(candidate.password));
      return loginMatches && passwordMatches;
    },

    hasSession(token: string | undefined, now: number) {
      return token !== undefined && (sessions.get(token) ?? 0) > now;
    },

    createSession(now: number) {
      for (const [token, expiry] of sessions) {
        if (expiry <= now) sessions.delete(token);
      }
      const token = randomUUID();
      sessions.set(token, now + adminSessionSeconds * 1000);
      return token;
    },

    revokeSession(token: string) {
      sessions.delete(token);
    },
  };
}
