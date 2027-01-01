import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";
import appConfig from "../native/app.json";
export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(appConfig.expo.version) },
  server: {
    port: 5173,
    host: "127.0.0.1",
    proxy: { "/api": { target: "http://127.0.0.1:8787", ws: true } },
  },
  plugins: [
    tailwindcss(),
    react(),
    VitePWA({
      registerType: "prompt",
      injectRegister: "auto",
      includeAssets: ["kotoseto-icon.svg", "kotoseto-icon-180.png"],
      manifest: {
        // navigator.install() needs it. The same as the default (start_url),
        // so apps that are already installed stay the same app.
        id: "/",
        // Chrome shows it as the name of the installed app.
        name: "コトセト",
        short_name: "コトセト",
        description:
          "やることが整う。毎日が進む。タスクと会話をひとつの場所で管理するKotoseto。",
        theme_color: "#f2efff",
        background_color: "#f7f8ff",
        display: "standalone",
        lang: "ja",
        start_url: "/",
        icons: [
          {
            src: "/kotoseto-icon-192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "/kotoseto-icon-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "/kotoseto-icon.svg",
            sizes: "any",
            type: "image/svg+xml",
            purpose: "any",
          },
          {
            src: "/kotoseto-icon-maskable-512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      },
      workbox: {
        globPatterns: ["**/*.{js,css,html,svg,png,woff2}"],
        // RevenueCat's SDK: large, and used by the purchase page only.
        globIgnores: ["**/Purchases*.js"],
        navigateFallbackDenylist: [/^\/api\//],
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
      },
    }),
  ],
  build: { sourcemap: false },
});
