import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const host = process.env.WEB_HOST ?? "127.0.0.1";
const port = Number(process.env.WEB_PORT ?? "5173");
const proxy = {
  "/api": {
    target: "http://127.0.0.1:" + (process.env.GAME_SERVER_PORT ?? "3001"),
    ws: true,
  },
};

export default defineConfig({
  plugins: [react()],
  server: { host, port, proxy },
  preview: { host, port, proxy },
});
