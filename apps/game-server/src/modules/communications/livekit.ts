import { AccessToken, RoomServiceClient, TrackSource } from "livekit-server-sdk";

export interface MediaConfig {
  apiUrl: string;
  publicUrl: string;
  apiKey: string;
  secret: string;
}

export function readMediaConfig(env: NodeJS.ProcessEnv): MediaConfig | undefined {
  const publicUrl = env.LIVEKIT_URL;
  const apiKey = env.LIVEKIT_API_KEY;
  const secret = env.LIVEKIT_API_SECRET;
  if (!publicUrl || !apiKey || !secret) return;
  return { publicUrl, apiKey, secret, apiUrl: env.LIVEKIT_API_URL || publicUrl.replace(/^ws/, "http") };
}

export function createMediaRooms(config: MediaConfig, warn: (error: unknown) => void) {
  const service = new RoomServiceClient(config.apiUrl, config.apiKey, config.secret, { requestTimeout: 4 });

  const rooms = new Set<string>();

  async function retire(room: string) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await service.deleteRoom(room);
        rooms.delete(room);
        return;
      } catch (error) {
        if (attempt === 2) warn(error);
      }
    }
  }

  return {
    async issue(room: string, identity: string, allowed: () => boolean) {
      await service.createRoom({ name: room, emptyTimeout: 60, departureTimeout: 30 });
      rooms.add(room);
      if (!allowed()) {
        await retire(room);
        return;
      }
      const token = new AccessToken(config.apiKey, config.secret, { identity, ttl: "45s" });
      token.addGrant({
        room, roomJoin: true, canPublish: true, canSubscribe: true,
        canPublishSources: [TrackSource.MICROPHONE], canPublishData: false,
      });
      return { url: config.publicUrl, token: await token.toJwt() };
    },

    retire,

    async close() {
      await Promise.all([...rooms].map(retire));
    },
  };
}

export type MediaRooms = ReturnType<typeof createMediaRooms>;
