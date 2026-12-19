import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "wxt";

/**
 * TEST-ONLY config for the eval harness sanity run.
 * Identical to wxt.config.ts except it adds `host_permissions: ["http://127.0.0.1/*"]`
 * so the runner can inject into local fixtures headlessly without a user grant.
 * NEVER ship or load this build as the product; production builds use wxt.config.ts.
 */
export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  srcDir: ".",
  outDir: "eval/.output-evaltest",
  alias: {
    "@lib": "src/lib",
    "@components": "src/components",
  },
  manifest: {
    name: "ChromeDive",
    short_name: "ChromeDive",
    description: "ChromeDive eval-test build (host_permissions added for fixtures only).",
    version: "0.1.0",
    permissions: ["activeTab", "scripting", "sidePanel", "storage"],
    host_permissions: ["http://127.0.0.1/*"],
    optional_host_permissions: ["http://*/*", "https://*/*"],
    action: {
      default_title: "Open ChromeDive",
      default_icon: {
        16: "icon/16.png",
        32: "icon/32.png",
        48: "icon/48.png",
        128: "icon/128.png",
      },
    },
    web_accessible_resources: [
      {
        resources: ["content-scripts/content.css"],
        matches: ["http://*/*", "https://*/*"],
      },
    ],
  },
  vite: () => ({
    plugins: [tailwindcss()],
  }),
  hooks: {
    // Keep in sync with wxt.config.ts: Side Panel-only vendor chunks
    // (react/react-dom/scheduler + zod) so the eval build exercises the same
    // chunking as production. Background/content IIFE builds are untouched.
    "vite:build:extendConfig"(entrypoints, viteConfig) {
      if (!entrypoints.some((entry) => entry.name === "sidepanel")) return;
      const manualChunks = (id: string): string | undefined => {
        if (!id.includes("node_modules")) return undefined;
        if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) {
          return "vendor-react";
        }
        if (/[\\/]node_modules[\\/]zod[\\/]/.test(id)) {
          return "vendor-zod";
        }
        return undefined;
      };
      const rollupOptions = (viteConfig.build ??= {}).rollupOptions;
      const output = rollupOptions?.output;
      if (Array.isArray(output)) {
        for (const options of output) options.manualChunks = manualChunks;
      } else {
        viteConfig.build!.rollupOptions = {
          ...rollupOptions,
          output: { ...(output ?? {}), manualChunks },
        };
      }
    },
    "build:manifestGenerated"(_wxt, manifest) {
      const war = manifest.web_accessible_resources;
      if (Array.isArray(war) && war.length > 0 && typeof war[0] !== "string") {
        const entries = war as Array<{
          resources: string[];
          matches?: string[];
          use_dynamic_url?: boolean;
        }>;
        manifest.web_accessible_resources = entries.filter((entry) => {
          const isAutoCss =
            entry.resources.every((resource) => resource === "content-scripts/content.css") &&
            Array.isArray(entry.matches) &&
            entry.matches.length === 0;
          return !isAutoCss;
        }) as typeof manifest.web_accessible_resources;
      }
    },
  },
});
