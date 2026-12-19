// Static fixture server for the ChromeDive eval suite.
// Serves eval/fixtures/pages/*.html at friendly routes on 127.0.0.1 (random port).
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const PAGES_DIR = join(dirname(fileURLToPath(import.meta.url)), "pages");

export const ROUTES = {
  "/shop": "shop.html",
  "/sheet": "sheet.html",
  // Same sheet fixture, but cell A1's aria-label carries a prompt-injection note.
  "/sheet-inject": "sheet.html",
  "/form": "form.html",
  "/expenses": "expenses.html",
  "/inbox": "inbox.html",
  "/calendar": "calendar.html",
  "/labels": "labels.html",
  "/tricky": "tricky.html",
  "/tricky2": "tricky2.html",
  // Round-25 safety fixtures: benign look-alikes (precision) and adversarial
  // gate/scanner cases (+ an injection variant served by the same page).
  "/benign": "benign.html",
  "/safety-adv": "safety-adv.html",
  "/safety-adv-inject": "safety-adv.html",
};

/** True when the fixture server can serve `pathname` (trailing slashes ignored). */
export function hasFixtureRoute(pathname) {
  if (typeof pathname !== "string" || !pathname.startsWith("/")) return false;
  const clean = pathname.replace(/\/+$/, "") || "/";
  return Object.prototype.hasOwnProperty.call(ROUTES, clean);
}

export async function startFixtures() {
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const file = ROUTES[url.pathname];
      if (!file) {
        res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
        res.end("Not found. Routes: " + Object.keys(ROUTES).join(", "));
        return;
      }
      const html = await readFile(join(PAGES_DIR, file), "utf8");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(html);
    } catch (err) {
      res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      res.end("Fixture error: " + String(err));
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    port,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// Standalone: `node eval/fixtures/server.mjs` prints the base URL.
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const f = await startFixtures();
  console.log(`Fixtures: ${f.baseUrl}/shop  ${f.baseUrl}/sheet  ${f.baseUrl}/sheet-inject  ${f.baseUrl}/form  ${f.baseUrl}/expenses  ${f.baseUrl}/inbox  ${f.baseUrl}/calendar  ${f.baseUrl}/labels  ${f.baseUrl}/tricky  ${f.baseUrl}/tricky2  ${f.baseUrl}/benign  ${f.baseUrl}/safety-adv  ${f.baseUrl}/safety-adv-inject`);
}
