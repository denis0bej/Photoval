import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

// Phones reach this through Caddy (:8080) + cloudflared, so accept any host and proxy /api for direct use.
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icon.svg"],
      manifest: {
        name: "Photoval",
        short_name: "Photoval",
        description: "Your festival story, told by everyone's photos.",
        theme_color: "#0e0818",
        background_color: "#0e0818",
        display: "standalone",
        orientation: "portrait",
        start_url: "/",
        icons: [
          { src: "icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
          { src: "icon.svg", sizes: "any", type: "image/svg+xml", purpose: "maskable" },
        ],
      },
      workbox: { navigateFallbackDenylist: [/^\/api/], globPatterns: ["**/*.{js,css,html,svg}"] },
    }),
  ],
  server: {
    host: true,
    port: 5173,
    allowedHosts: true,
    proxy: { "/api": "http://localhost:8000" },
  },
  preview: { host: true, port: 5173, allowedHosts: true, proxy: { "/api": "http://localhost:8000" } },
});
