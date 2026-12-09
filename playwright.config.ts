import { resolve } from "node:path";
import { defineConfig } from "@playwright/test";

const quarterURL = "http://127.0.0.1:4173";
const entryURL = "http://127.0.0.1:4189";
const engineerURL = "http://127.0.0.1:4174";
const equipmentURL = "http://127.0.0.1:4175";
const locationsURL = "http://127.0.0.1:4178";
const inventoryURL = "http://127.0.0.1:4177";
const cityURL = "http://127.0.0.1:4185";
const trafficURL = "http://127.0.0.1:4182";
const firefoxURL = "http://127.0.0.1:4183";
const voiceURL = "http://127.0.0.1:4176";
const firefoxEnabled = process.env.PILOT_FIREFOX === "1";
const firefoxOptions = {
  firefoxUserPrefs: {
    "media.navigator.streams.fake": true,
    "media.navigator.permission.disabled": true,
    "media.autoplay.default": 0,
  },
};
const voiceConfigured = !!(process.env.LIVEKIT_URL && process.env.LIVEKIT_API_KEY && process.env.LIVEKIT_API_SECRET);
const pilot = (url: string) => url + "/pilot";

function servers(baseURL: string, serverPort: string, worldEnv: Record<string, string> = {}) {
  const backendEnv: Record<string, string> = {
    ORGANIZER_KEY: "mvp-01-e2e", GAME_SERVER_PORT: serverPort, GAME_SERVER_HOST: "127.0.0.1",
    GAME_PILOT_SCENARIO: "1", ...worldEnv,
  };
  const frontendEnv: Record<string, string> = {
    WEB_PORT: new URL(baseURL).port, WEB_HOST: "127.0.0.1", GAME_SERVER_PORT: serverPort,
  };
  return [
    { command: "pnpm --filter @sbs/game-server start", port: Number(serverPort), env: backendEnv },
    { command: "pnpm --filter @sbs/web dev", url: baseURL, env: frontendEnv },
  ];
}

export default defineConfig({
  testDir: "./tests/e2e",
  outputDir: "./.playwright-results",
  workers: 1,
  use: {
    browserName: "chromium",
    launchOptions: { executablePath: process.env.CHROMIUM_EXECUTABLE },
  },
  projects: [
    { name: "entry", testMatch: "**/entry.spec.ts", use: { baseURL: entryURL } },
    { name: "admin", testMatch: "**/admin.spec.ts", use: { baseURL: entryURL } },
    { name: "quarter", testMatch: "**/quarter.spec.ts", use: { baseURL: pilot(quarterURL) } },
    { name: "city", testMatch: "**/city.spec.ts", use: { baseURL: pilot(cityURL) } },
    { name: "traffic", testMatch: "**/traffic.spec.ts", use: { baseURL: pilot(trafficURL) } },
    { name: "engineer", testMatch: "**/engineer.spec.ts", use: { baseURL: pilot(engineerURL) } },
    { name: "equipment", testMatch: "**/equipment.spec.ts", use: { baseURL: pilot(equipmentURL) } },
    { name: "locations", testMatch: "**/locations.spec.ts", use: { baseURL: pilot(locationsURL) } },
    { name: "inventory", testMatch: "**/inventory.spec.ts", use: { baseURL: pilot(inventoryURL) } },
    ...(firefoxEnabled ? [
      { name: "quarter-firefox", testMatch: "**/traffic.spec.ts", use: {
        browserName: "firefox" as const, baseURL: pilot(firefoxURL), launchOptions: firefoxOptions,
      } },
      ...(voiceConfigured ? [{ name: "voice-firefox", testMatch: "**/voice.spec.ts", use: {
        browserName: "firefox" as const, baseURL: pilot("http://127.0.0.1:4184"), launchOptions: firefoxOptions,
      } }] : []),
    ] : []),
    ...(voiceConfigured ? [{
      name: "voice",
      testMatch: "**/voice.spec.ts",
      use: {
        baseURL: pilot(voiceURL),
        launchOptions: {
          executablePath: process.env.CHROMIUM_EXECUTABLE,
          args: [
            "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream",
            "--autoplay-policy=no-user-gesture-required",
            "--use-file-for-fake-audio-capture=" + resolve(__dirname, "tests/e2e/fixtures/voice-tone.wav"),
          ],
        },
      },
    }] : []),
  ],
  webServer: [
    ...servers(entryURL, "3329", {
      ADMIN_LOGIN: "test-admin", ADMIN_PASSWORD: "admin-test-secret", GAME_CITY_MAP: "1", GAME_PILOT_SCENARIO: "0",
    }),
    ...servers(quarterURL, "3301"), ...servers(engineerURL, "3302"), ...servers(equipmentURL, "3303"), ...servers(inventoryURL, "3305"),
    ...servers(locationsURL, "3318"),
    ...servers(trafficURL, "3322"),
    ...servers(cityURL, "3326", { GAME_CITY_MAP: "1" }),
    ...(voiceConfigured ? servers(voiceURL, "3304") : []),
    ...(firefoxEnabled ? servers(firefoxURL, "3323") : []),
    ...(firefoxEnabled && voiceConfigured ? servers("http://127.0.0.1:4184", "3324") : []),
  ],
});
