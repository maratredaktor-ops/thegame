import { defineConfig } from "@playwright/test";

const quarterURL = "http://127.0.0.1:4173";
const engineerURL = "http://127.0.0.1:4174";
const equipmentURL = "http://127.0.0.1:4175";

function servers(baseURL: string, serverPort: string) {
  const backendEnv: Record<string, string> = {
    ORGANIZER_KEY: "mvp-01-e2e", GAME_SERVER_PORT: serverPort, GAME_SERVER_HOST: "127.0.0.1",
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
    { name: "quarter", testIgnore: ["**/engineer.spec.ts", "**/equipment.spec.ts"], use: { baseURL: quarterURL } },
    { name: "engineer", testMatch: "**/engineer.spec.ts", use: { baseURL: engineerURL } },
    { name: "equipment", testMatch: "**/equipment.spec.ts", use: { baseURL: equipmentURL } },
  ],
  webServer: [...servers(quarterURL, "3301"), ...servers(engineerURL, "3302"), ...servers(equipmentURL, "3303")],
});
