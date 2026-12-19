import { existsSync } from "node:fs";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const apiTarget = process.env.VITE_API_TARGET || "http://127.0.0.1:3001";
const proxy = {
  "/api": { target: apiTarget, changeOrigin: true },
  "/health": { target: apiTarget, changeOrigin: true },
};

// Build only controls supported by the API modules bundled in this checkout.
// The API still authorizes every operation. OCR availability is runtime-specific.
const bundled = (file: string) => existsSync(new URL("../api/src/" + file, import.meta.url));

export default defineConfig({
  define: {
    __WORKSPACE_MODULES__: JSON.stringify({
      identity: bundled("identityLifecycle.ts"),
      recovery: bundled("recovery.ts"),
      archive: bundled("documentArchive.ts"),
      returns: bundled("../migrations/020_payment_returns.sql"),
    }),
  },
  plugins: [react(), tailwindcss()],
  server: { proxy },
  preview: { proxy },
});
