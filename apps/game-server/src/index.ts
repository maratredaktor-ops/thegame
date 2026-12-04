import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { buildServer } from "./transport/server";

const host = process.env.GAME_SERVER_HOST ?? "127.0.0.1";
const port = Number(process.env.GAME_SERVER_PORT ?? "3001");
const credentials = process.env.CREDENTIALS_DIRECTORY;
const organizerKey = process.env.ORGANIZER_KEY ?? (
  credentials ? (await readFile(join(credentials, "organizer-key"), "utf8")).trim() : ""
);
const trustLocalProxy = process.env.GAME_SERVER_TRUST_LOCAL_PROXY === "1";
const app = await buildServer(organizerKey, true, trustLocalProxy);

try {
  await app.listen({ host, port });
} catch (error) {
  app.log.error(error);
  process.exitCode = 1;
}
