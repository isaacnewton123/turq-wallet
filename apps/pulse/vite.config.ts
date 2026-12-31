import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { PULSE_SECURITY_HEADERS } from "./src/lib/security-headers";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 3200,
  },
  preview: {
    port: 3200,
    headers: {
      ...PULSE_SECURITY_HEADERS,
    },
  },
  build: {
    outDir: "dist",
    sourcemap: false,
  },
});
