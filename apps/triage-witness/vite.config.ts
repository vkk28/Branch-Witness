import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/** Fails the build if any first-paint (entry) chunk exceeds Vite's default 500 kB warning size. */
const ENTRY_BUDGET_BYTES = 500 * 1024;
function entryChunkBudget(): Plugin {
  return {
    name: "branchwitness-entry-chunk-budget",
    apply: "build",
    generateBundle(_options, bundle) {
      for (const chunk of Object.values(bundle)) {
        if (chunk.type === "chunk" && chunk.isEntry && chunk.code.length > ENTRY_BUDGET_BYTES) {
          this.error(
            `Entry chunk ${chunk.fileName} is ${(chunk.code.length / 1024).toFixed(1)} kB (budget ${ENTRY_BUDGET_BYTES / 1024} kB). Lazy-load heavy dependencies.`
          );
        }
      }
    },
  };
}

const crossOriginHeaders = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
};

export default defineConfig({
  plugins: [react(), entryChunkBudget()],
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
    // The only chunk above 500 kB is @getodk/xforms-engine (~920 kB), which is dynamically
    // imported after first paint (see loadOdkEngine). Entry chunks are held to 500 kB by
    // entryChunkBudget() above, so this limit only covers that lazy engine chunk.
    chunkSizeWarningLimit: 1000,
  },
  worker: {
    format: "es",
  },
  optimizeDeps: {
    exclude: ["z3-solver"],
  },
});
