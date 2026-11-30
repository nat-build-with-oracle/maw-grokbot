/**
 * Desk HTTP server — static UI + SSE state + two POSTs, loopback only.
 *
 * Everything the page can do reaches the user's chats, so it is fenced three
 * ways: it listens on 127.0.0.1, it answers only requests whose Host is
 * loopback (DNS rebinding), and every API call needs the per-launch token the
 * served page carries (a foreign web page cannot read it).
 */
import { randomBytes } from "node:crypto";
import { type Session, type Snapshot } from "./session";

const WEB = `${import.meta.dir}/../desk/web`;

const MIME: Record<string, string> = {
  html: "text/html; charset=utf-8", css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8",
  woff2: "font/woff2", svg: "image/svg+xml", png: "image/png",
};

export interface DeskServer { url: string; token: string; stop(): void }

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

/** icons/*.svg → one JSON map of inner markup, so the page needs no network and no build. */
async function iconsJs(): Promise<string> {
  const map: Record<string, string> = {};
  const glob = new Bun.Glob("*.svg");
  for await (const f of glob.scan({ cwd: `${WEB}/icons` })) {
    const svg = await Bun.file(`${WEB}/icons/${f}`).text();
    const inner = svg.replace(/^[\s\S]*?>\s*/, "").replace(/<\/svg>\s*$/, "").replace(/\s+/g, " ").trim();
    map[f.replace(/\.svg$/, "")] = inner;
  }
  return `window.ICONS=${JSON.stringify(map)};`;
}

export async function startDeskServer(session: Session, port: number): Promise<DeskServer> {
  const token = randomBytes(18).toString("base64url");
  const icons = await iconsJs();
  const enc = new TextEncoder();
  const hostOk = (req: Request) => {
    const host = (req.headers.get("host") ?? "").replace(/:\d+$/, "");
    return host === "127.0.0.1" || host === "localhost";
  };

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port,
    idleTimeout: 0, // the event stream stays open
    async fetch(req) {
      if (!hostOk(req)) return new Response("forbidden", { status: 403 });
      const url = new URL(req.url);
      const p = url.pathname;

      if (p === "/api/events") {
        if (url.searchParams.get("t") !== token) return new Response("forbidden", { status: 403 });
        let off = () => {};
        let beat: ReturnType<typeof setInterval> | undefined;
        const stream = new ReadableStream<Uint8Array>({
          start(ctrl) {
            const push = (s: Snapshot) => {
              try { ctrl.enqueue(enc.encode(`data: ${JSON.stringify(s)}\n\n`)); } catch { off(); }
            };
            push(session.current);
            off = session.subscribe(push);
            beat = setInterval(() => { try { ctrl.enqueue(enc.encode(": hb\n\n")); } catch { off(); } }, 15_000);
          },
          cancel() { off(); clearInterval(beat); },
        });
        return new Response(stream, {
          headers: { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" },
        });
      }

      if (p === "/api/send" || p === "/api/open") {
        if (req.method !== "POST" || req.headers.get("x-desk-token") !== token) return json({ error: "forbidden" }, 403);
        let body: unknown;
        try { body = await req.json(); } catch { return json({ error: "bad json" }, 400); }
        const field = p === "/api/send" ? "text" : "name";
        const val = typeof body === "object" && body !== null ? (body as Record<string, unknown>)[field] : undefined;
        if (typeof val !== "string" || !val.trim()) return json({ error: `${field} required` }, 400);
        try {
          if (p === "/api/send") await session.send(val.trim());
          else await session.open(val.trim());
          return json({ ok: true });
        } catch (e) {
          return json({ ok: false, error: e instanceof Error ? e.message : String(e) }, 200);
        }
      }

      if (p === "/icons.js") return new Response(icons, { headers: { "content-type": MIME.js! } });

      // static files from desk/web; the index carries the token
      const rel = p === "/" ? "index.html" : decodeURIComponent(p.slice(1));
      if (rel.includes("..")) return new Response("not found", { status: 404 });
      const file = Bun.file(`${WEB}/${rel}`);
      if (!(await file.exists())) return new Response("not found", { status: 404 });
      const ext = rel.split(".").pop() ?? "";
      const headers = { "content-type": MIME[ext] ?? "application/octet-stream", "cache-control": "no-store" };
      if (rel === "index.html") return new Response((await file.text()).replace("__DESK_TOKEN__", token), { headers });
      return new Response(file, { headers });
    },
  });
  return { url: `http://127.0.0.1:${server.port}/`, token, stop: () => void server.stop(true) };
}
