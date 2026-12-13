import { afterAll, beforeAll, expect, test } from "bun:test";
import { mainCandidates, pageTarget } from "../lib/cdp";

// Grok Bot 2026-12 opens an element-pick overlay on every display and a small second window. All of them carry
// app.asar in their URL, so the first match was an empty overlay and every command found "no agent rows".
const base = "file:///Applications/Grok%20Bot.app/Contents/Resources/app.asar/dist/renderer";
const overlay = (id: string) => ({ id, type: "page", title: "Sand", url: `${base}/src/electron-renderer/spotlight/element-pick-overlay/element-pick-overlay.html`, webSocketDebuggerUrl: `ws://x/${id}` });
const main = (id: string, port = 1) => ({ id, type: "page", title: "Grok Bot", url: `${base}/index.html`, webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/page/${id}` });

test("the overlays are never the main window; the index.html pages are", () => {
  const list = [overlay("o1"), overlay("o2"), overlay("o3"), main("small"), main("big"), { id: "w", type: "service_worker", title: "Grok Bot", url: base, webSocketDebuggerUrl: "ws://x/w" }];
  expect(mainCandidates(list).map((p) => p.id)).toEqual(["small", "big"]);
});

test("an app with one window and no overlays works as before", () => {
  expect(mainCandidates([main("only")]).map((p) => p.id)).toEqual(["only"]);
  // an older build without index.html in the URL: any app page that is not an overlay
  expect(mainCandidates([{ id: "a", type: "page", title: "Grok Bot", url: "app://x", webSocketDebuggerUrl: "ws://x/a" }]).map((p) => p.id)).toEqual(["a"]);
  expect(mainCandidates([overlay("o1")])).toEqual([]);
});

// two index.html windows: pageTarget asks each for its size and drives the bigger one
let server: ReturnType<typeof Bun.serve>;
const before = process.env.GROKBOT_CDP_PORT;
beforeAll(() => {
  server = Bun.serve({
    port: 0,
    fetch(req, srv) {
      const u = new URL(req.url);
      if (u.pathname === "/json/list") return Response.json([overlay("o1"), main("small", server.port), overlay("o2"), main("big", server.port)]);
      return srv.upgrade(req, { data: { page: u.pathname.split("/").pop() } }) ? undefined : new Response("no", { status: 400 });
    },
    websocket: {
      message(ws, data) {
        const { id, method } = JSON.parse(String(data));
        const area = (ws.data as { page: string }).page === "big" ? 984 * 902 : 589 * 395;
        ws.send(JSON.stringify({ id, result: method === "Runtime.evaluate" ? { result: { value: area } } : {} }));
      },
    },
  });
  process.env.GROKBOT_CDP_PORT = String(server.port);
});
afterAll(() => {
  server.stop(true);
  if (before === undefined) delete process.env.GROKBOT_CDP_PORT;
  else process.env.GROKBOT_CDP_PORT = before;
});

test("of two app windows, the bigger one is driven", async () => {
  expect((await pageTarget()).id).toBe("big");
});
