import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Session } from "../lib/session";
import { startDeskServer, type DeskServer } from "../lib/desk-server";

// the session is never started: no CDP, the server still has to guard and serve
let server: DeskServer;
let base: string;
const session = new Session();

beforeAll(async () => {
  server = await startDeskServer(session, 0);
  base = server.url.replace(/\/$/, "");
});
afterAll(() => server.stop());

describe("desk server", () => {
  test("index carries the launch token", async () => {
    const html = await (await fetch(`${base}/`)).text();
    expect(html).toContain(`content="${server.token}"`);
    expect(html).not.toContain("__DESK_TOKEN__");
  });

  test("rejects a foreign Host header (DNS rebinding)", async () => {
    const res = await fetch(`${base}/`, { headers: { host: "evil.example" } });
    expect(res.status).toBe(403);
  });

  test("event stream needs the token", async () => {
    expect((await fetch(`${base}/api/events`)).status).toBe(403);
    expect((await fetch(`${base}/api/events?t=nope`)).status).toBe(403);
  });

  test("event stream sends the current snapshot first", async () => {
    const res = await fetch(`${base}/api/events?t=${server.token}`);
    const reader = res.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();
    expect(first.startsWith("data: ")).toBe(true);
    const snap = JSON.parse(first.slice(6));
    expect(snap.agents).toEqual([]);
    expect(snap.error).toBeTruthy(); // never started: not connected
  });

  test("send and open need POST + token + a field", async () => {
    expect((await fetch(`${base}/api/send`, { method: "POST", body: "{}" })).status).toBe(403);
    expect((await fetch(`${base}/api/send`, { method: "GET", headers: { "x-desk-token": server.token } })).status).toBe(403);
    const empty = await fetch(`${base}/api/send`, { method: "POST", headers: { "x-desk-token": server.token }, body: "{}" });
    expect(empty.status).toBe(400);
    const open = await fetch(`${base}/api/open`, { method: "POST", headers: { "x-desk-token": server.token }, body: "{}" });
    expect(open.status).toBe(400);
  });

  test("send while Grok Bot is unreachable reports the reason, not a crash", async () => {
    const res = await fetch(`${base}/api/send`, {
      method: "POST", headers: { "x-desk-token": server.token }, body: JSON.stringify({ text: "hi" }),
    });
    const body = await res.json() as { ok: boolean; error: string };
    expect(body.ok).toBe(false);
    expect(body.error.length).toBeGreaterThan(0);
  });

  test("icons and fonts are served; path traversal is not", async () => {
    const icons = await (await fetch(`${base}/icons.js`)).text();
    expect(icons).toContain("arrow-up");
    expect((await fetch(`${base}/fonts/newsreader-latin.woff2`)).status).toBe(200);
    expect((await fetch(`${base}/..%2fpackage.json`)).status).toBe(404);
  });
});
