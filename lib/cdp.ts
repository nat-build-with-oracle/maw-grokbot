/**
 * CDP transport for the Grok Bot desktop app (Electron).
 *
 * The app honors `--remote-debugging-port` even though its Node fuses are
 * locked down (verified 2026-11-28: RunAsNode/NODE_OPTIONS/--inspect disabled,
 * asar integrity on — the Chromium switch still opens the port). Talk only to
 * loopback; never navigate the page; drive the real UI (compose, click Send).
 *
 * Configure: GROKBOT_CDP_PORT (default 9222), GROKBOT_APP (default
 * /Applications/Grok Bot.app on macOS, /opt/Grok Bot on Linux).
 */

export function cdpPort(): number {
  return Number(process.env.GROKBOT_CDP_PORT ?? 9222);
}
export function cdpEndpoint(): string {
  return `http://127.0.0.1:${cdpPort()}`;
}
export function appPath(platform: NodeJS.Platform = process.platform): string {
  return process.env.GROKBOT_APP ?? (platform === "linux" ? "/opt/Grok Bot" : "/Applications/Grok Bot.app");
}
/** The executable inside the install: macOS bundle vs. the Linux package dir (.deb/.rpm → /opt/Grok Bot/grok-bot). */
export function appBinary(platform: NodeJS.Platform = process.platform): string {
  return platform === "linux" ? `${appPath(platform)}/grok-bot` : `${appPath(platform)}/Contents/MacOS/Grok Bot`;
}

export interface PageTarget { id: string; title: string; url: string; ws: string }

interface RawTarget { type?: unknown; title?: unknown; url?: unknown; id?: unknown; webSocketDebuggerUrl?: unknown }

function isRawTarget(v: unknown): v is RawTarget {
  return typeof v === "object" && v !== null;
}

/** The renderer page of the app; throws a friendly error when CDP is closed. */
export async function pageTarget(): Promise<PageTarget> {
  let list: unknown;
  try {
    const res = await fetch(`${cdpEndpoint()}/json/list`);
    list = await res.json();
  } catch {
    throw new Error(
      `Grok Bot CDP not reachable on ${cdpEndpoint()} — run \`maw grokbot launch\`` +
        ` (restarts the app with --remote-debugging-port=${cdpPort()})`,
    );
  }
  if (!Array.isArray(list)) throw new Error("unexpected /json/list payload");
  const candidates = mainCandidates(list);
  if (!candidates.length) throw new Error(`no Grok Bot page target on ${cdpEndpoint()} (targets: ${list.length})`);
  return candidates.length === 1 ? candidates[0]! : await largestWindow(candidates);
}

/**
 * The page targets that can be the app's main window, best first. Grok Bot opens an element-pick overlay on every
 * display (spotlight/element-pick-overlay, title "Sand") and a small second index.html window; the overlays carry
 * app.asar in their URL too, so "the first page that matches" read an empty overlay: no agent rows, no composer
 * (2026-12-13, eight overlays on four displays before the main window in /json/list).
 */
export function mainCandidates(list: unknown[]): PageTarget[] {
  const pages: PageTarget[] = [];
  for (const t of list) {
    if (!isRawTarget(t) || t.type !== "page" || typeof t.id !== "string" || typeof t.webSocketDebuggerUrl !== "string") continue;
    const title = String(t.title ?? "");
    const url = String(t.url ?? "");
    if (!/Grok\s*Bot|app\.asar/i.test(`${title} ${url}`) || /element-pick-overlay|\/spotlight\//i.test(url)) continue;
    pages.push({ id: t.id, title, url, ws: t.webSocketDebuggerUrl });
  }
  const main = pages.filter((p) => /\/renderer\/index\.html(?:[?#]|$)/.test(p.url));
  return main.length ? main : pages;
}

/** Several main-window candidates: the biggest window is the app (the small one holds no agent list). */
async function largestWindow(candidates: PageTarget[]): Promise<PageTarget> {
  let best = candidates[0]!;
  let bestArea = -1;
  for (const c of candidates) {
    let area = 0;
    try {
      const cdp = await Cdp.connect(c);
      try {
        area = Number(await cdp.ev<number>("innerWidth * innerHeight")) || 0;
      } finally {
        cdp.close();
      }
    } catch {
      // a window that does not answer is not the one to drive
    }
    if (area > bestArea) [best, bestArea] = [c, area];
  }
  return best;
}

interface EvalResult {
  result?: {
    result?: { value?: unknown };
    data?: unknown;
    exceptionDetails?: { exception?: { description?: unknown }; text?: unknown };
  };
}

function isEvalResult(v: unknown): v is EvalResult {
  return typeof v === "object" && v !== null;
}

export class Cdp {
  private ws: WebSocket;
  private nextId = 0;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private closed = false;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.addEventListener("message", (ev) => {
      let msg: unknown;
      try { msg = JSON.parse(String(ev.data)); } catch { return; }
      if (typeof msg !== "object" || msg === null || !("id" in msg) || typeof msg.id !== "number") return;
      const waiter = this.pending.get(msg.id);
      if (!waiter) return;
      this.pending.delete(msg.id);
      const error = "error" in msg ? msg.error : undefined;
      if (error !== undefined) waiter.reject(new Error(JSON.stringify(error)));
      else waiter.resolve(msg);
    });
    ws.addEventListener("close", () => {
      if (!this.closed) for (const { reject } of this.pending.values()) reject(new Error("CDP connection closed"));
      this.pending.clear();
    });
  }

  static async connect(target?: PageTarget): Promise<Cdp> {
    const t = target ?? (await pageTarget());
    const ws = new WebSocket(t.ws);
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const timer = setTimeout(() => reject(new Error("CDP websocket connect timeout")), 5_000);
    ws.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
    ws.addEventListener("error", () => { clearTimeout(timer); reject(new Error("CDP websocket error")); }, { once: true });
    await promise;
    const cdp = new Cdp(ws);
    await cdp.call("Runtime.enable");
    return cdp;
  }

  private call(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    if (this.closed) throw new Error("CDP closed");
    const id = ++this.nextId;
    this.pending.set(id, { resolve, reject });
    this.ws.send(JSON.stringify({ id, method, params }));
    const timer = setTimeout(() => {
      if (this.pending.has(id)) {
        this.pending.delete(id);
        reject(new Error(`CDP call timeout: ${method}`));
      }
    }, 15_000);
    // an armed timer keeps Bun's event loop alive: without this every command lingered 15 s after its last call
    promise.then(() => clearTimeout(timer), () => clearTimeout(timer));
    return promise;
  }

  /** Evaluate an expression in the page; returns its JSON value. */
  async ev<T = unknown>(expression: string): Promise<T> {
    const raw = await this.call("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (!isEvalResult(raw) || raw.result === undefined) throw new Error("unexpected Runtime.evaluate envelope");
    if (raw.result.exceptionDetails) {
      const d = raw.result.exceptionDetails;
      const desc = d.exception?.description ?? d.text;
      throw new Error(`page error: ${String(desc).slice(0, 300)}`);
    }
    // generic boundary: CDP returns unknown JSON; the caller's T owns the shape
    const value = raw.result.result?.value as T;
    return value;
  }

  /** Trusted left click at viewport coordinates (Input domain). */
  async clickAt(x: number, y: number): Promise<void> {
    await this.call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await this.call("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await this.call("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  }

  /** Trusted right click at viewport coordinates — opens the roster row's context menu. */
  async rightClickAt(x: number, y: number): Promise<void> {
    await this.call("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await this.call("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "right", clickCount: 1 });
    await this.call("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "right", clickCount: 1 });
  }

  /** Trusted key press (Input domain) — Enter, Escape, … */
  async press(key: "Enter" | "Escape"): Promise<void> {
    const code = key, vk = key === "Enter" ? 13 : 27;
    await this.call("Input.dispatchKeyEvent", { type: "keyDown", key, code, windowsVirtualKeyCode: vk });
    await this.call("Input.dispatchKeyEvent", { type: "keyUp", key, code, windowsVirtualKeyCode: vk });
  }

  /** Cmd+A in the focused field (the editing command, so it works in inputs and editors). */
  async selectAll(): Promise<void> {
    await this.call("Input.dispatchKeyEvent", { type: "keyDown", key: "a", code: "KeyA", modifiers: 4, windowsVirtualKeyCode: 65, commands: ["selectAll"] });
    await this.call("Input.dispatchKeyEvent", { type: "keyUp", key: "a", code: "KeyA", modifiers: 4, windowsVirtualKeyCode: 65 });
  }

  /** Type text into the focused field as trusted input. */
  async insertText(text: string): Promise<void> {
    await this.call("Input.insertText", { text });
  }

  /**
   * Put files into an <input type=file> found by a page expression, without any OS dialog
   * (DOM.setFileInputFiles fires the input's change event like a real pick).
   */
  async setFileInput(elementExpr: string, files: string[]): Promise<boolean> {
    const raw = await this.call("Runtime.evaluate", { expression: elementExpr, returnByValue: false });
    const objectId = isEvalResult(raw) ? (raw.result?.result as { objectId?: string } | undefined)?.objectId : undefined;
    if (!objectId) return false;
    await this.call("DOM.setFileInputFiles", { files, objectId });
    return true;
  }

  /** Drop local files onto the page at (x, y), like dragging them from Finder (no OS dialog). */
  async dropFiles(x: number, y: number, files: string[]): Promise<void> {
    const data = { items: [], files, dragOperationsMask: 1 };
    for (const type of ["dragEnter", "dragOver", "drop"] as const) await this.call("Input.dispatchDragEvent", { type, x, y, data });
  }

  /** PNG screenshot of the current viewport, base64-encoded. */
  async shot(): Promise<string> {
    const raw = await this.call("Page.captureScreenshot", { format: "png" });
    if (!isEvalResult(raw) || raw.result === undefined) throw new Error("unexpected screenshot envelope");
    const data = raw.result.data;
    if (typeof data !== "string") throw new Error("screenshot missing base64 data");
    return data;
  }

  close() {
    this.closed = true;
    try { this.ws.close(); } catch { /* already closed */ }
  }
}

/**
 * Main process of the app in `ps -Ao pid=,args=` output. Electron helpers (zygote, renderer,
 * gpu, utility — all carry `--type=`) share the main executable path on Linux, so skip them.
 */
export function findMainProcess(psOut: string, binary: string): { pid: number; cmd: string } | undefined {
  for (const line of psOut.split("\n")) {
    const m = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!m) continue;
    const cmd = m[2];
    if (cmd !== binary && !cmd.startsWith(`${binary} `)) continue;
    if (/\s--type=/.test(cmd)) continue;
    return { pid: Number(m[1]), cmd };
  }
  return undefined;
}

/** app running? port flag present? (best effort, for `status`/`launch`) */
export async function appProcess(): Promise<{ running: boolean; withCdpPort: boolean; pid?: number }> {
  try {
    const out = Bun.spawnSync(["ps", "-Ao", "pid=,args="], { stdout: "pipe" });
    const main = findMainProcess(out.stdout.toString(), appBinary());
    if (!main) return { running: false, withCdpPort: false };
    return { running: true, withCdpPort: main.cmd.includes(`--remote-debugging-port=${cdpPort()}`), pid: main.pid };
  } catch {
    return { running: false, withCdpPort: false };
  }
}
