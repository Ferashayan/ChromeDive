import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "wxt";

/**
 * ChromeDive — MV3 least-privilege configuration.
 *
 * Deliberately NOT present:
 *  - `chrome.debugger` / CDP
 *  - `<all_urls>` in required host permissions
 *  - the `tabs` permission
 *
 * The content script is registered with `registration: "runtime"` (see
 * `entrypoints/content.ts`), so it is NEVER auto-injected on every page and
 * does not appear in `manifest.content_scripts`. It is injected lazily via
 * `browser.scripting.executeScript` when the user invokes ChromeDive on the
 * active tab (backed by `activeTab`, or by the optional host permission the
 * user explicitly grants for persistent access across navigations).
 */
export default defineConfig({
  modules: ["@wxt-dev/module-react"],
  srcDir: ".",
  alias: {
    "@lib": "src/lib",
    "@components": "src/components",
  },
  manifest: {
    name: "ChromeDive",
    short_name: "ChromeDive",
    description:
      "Privacy-first visual co-pilot and guarded browser agent. Plans with structured JSON only — zero injected code.",
    version: "0.1.0",
    // Minimal required permissions. `sidePanel` is also auto-added by WXT.
    permissions: ["activeTab", "scripting", "sidePanel", "storage"],
    // Requested on demand from the Side Panel ("Grant access to this site").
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
    // The runtime-injected content script loads its Shadow DOM stylesheet via
    // `fetch(chrome.runtime.getURL("content-scripts/content.css"))`. Extension
    // resources fetched from a content script must be web-accessible. This is
    // NOT a host permission — it only exposes our own CSS file.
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
    "build:manifestGenerated"(_wxt, manifest) {
      // WXT auto-emits a web_accessible_resources entry for runtime-registered
      // content scripts with `matches: []` (never reachable). Drop it and keep
      // only our explicit http/https entry so the manifest stays clean.
      const war = manifest.web_accessible_resources;
      if (Array.isArray(war) && war.length > 0 && typeof war[0] !== "string") {
        const entries = war as Array<{
          resources: string[];
          matches?: string[];
          use_dynamic_url?: boolean;
        }>;
        const kept = entries.filter((entry) => {
          const isAutoCss =
            entry.resources.every((resource) => resource === "content-scripts/content.css") &&
            Array.isArray(entry.matches) &&
            entry.matches.length === 0;
          return !isAutoCss;
        });
        manifest.web_accessible_resources = kept as typeof manifest.web_accessible_resources;
      }
    },
  },
});
