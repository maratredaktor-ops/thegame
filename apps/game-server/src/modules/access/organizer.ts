import { createHash, randomUUID, timingSafeEqual } from "node:crypto";

export function createOrganizerAccess(key: string) {
  if (!key.trim()) throw new Error("Задайте ключ ORGANIZER_KEY для игрового сервера");

  const keyDigest = createHash("sha256").update(key).digest();
  const sessions = new Set<string>();

  return {
    acceptsKey(candidate: string) {
      const digest = createHash("sha256").update(candidate).digest();
      return timingSafeEqual(keyDigest, digest);
    },

    hasSession(session: string | undefined) {
      return session !== undefined && sessions.has(session);
    },

    createSession() {
      const session = randomUUID();
      sessions.add(session);
      return session;
    },
  };
}
