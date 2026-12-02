import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const crossOriginHeaders = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
};

export default defineConfig({
  plugins: [react()],
  define: {
    global: "globalThis",
  },
  server: {
    port: 4174,
    headers: crossOriginHeaders,
  },
  preview: {
    port: 4174,
    headers: crossOriginHeaders,
  },
  build: {
    target: "esnext",
  },
  worker: {
    format: "es",
  },
  optimizeDeps: {
    exclude: ["z3-solver"],
  },
});
