/**
 * Desk session — the one CDP-driving object behind `maw grokbot desk`.
 *
 * It owns a single connection to Grok Bot, polls the app (fast while a reply
 * is pending, slow when idle), turns what it reads into a Snapshot and pushes
 * it to subscribers only when it changed. Sending and opening go through the
 * same dom.ts expressions and the same ReplyWatch as `chat` and `tui`.
 */
import { Cdp, cdpEndpoint } from "./cdp";
import { activeAgentExpr, agentsExpr, draftExpr, readExpr, rowCenterExpr, sendExpr } from "./dom";
import { DEFAULT_TIMEOUT_S, ReplyWatch, busyExpr, type ReplyRow, type ReplyStage } from "./reply";

export interface DeskAgent { name: string; active: boolean }
/** `text` is what ReplyWatch matches on; `pretty` keeps paragraph breaks for display. */
export interface DeskMsg { you: boolean; text: string; pretty: string }

export type DeskStage =
  | { kind: "sending"; sentAt: number }
  | { kind: "sent"; sentAt: number; row: number | null }
  | { kind: "waiting"; sentAt: number; row: number | null }
  | { kind: "reply"; sentAt: number; row: number | null; elapsedS: number }
  | { kind: "stalled"; sentAt: number; row: number | null; elapsedS: number; lastRow: string };

export interface Snapshot {
  seq: number;
  agents: DeskAgent[];
  active: string | null;
  msgs: DeskMsg[];
  busy: boolean;
  /** CDP unreachable (message), null when connected */
  error: string | null;
  stage: DeskStage | null;
  /** a send or an open is running right now */
  working: "send" | "open" | null;
  endpoint: string;
}

/** Page expression: transcript rows with `text` (textContent) and `pretty` (innerText, block breaks kept). */
export const deskReadExpr = `(() => {
  const clean = (s) => s.replace(/[ \\t]+\\n/g, "\\n").replace(/\\n{3,}/g, "\\n\\n").trim();
  return [...document.querySelectorAll(".sand-transcript-row")].map(r => {
    const you = [...r.querySelectorAll("*")].some(el => el.children.length === 0 && el.textContent.trim() === "You");
    const prose = r.querySelector(".sand-message-prose");
    if (!prose && !you) return null;
    const text = (prose ?? r).textContent.trim();
    if (!text || /^(today|yesterday)\\b.*\\d{1,2}:\\d{2}\\s*(am|pm)?$/i.test(text)) return null;
    const pretty = prose ? clean(prose.innerText || text) : text.replace(/^You\\s*You\\s*/i, "").replace(/\\d{1,2}:\\d{2}\\s*(AM|PM)?$/i, "").trim();
    return { you, text, pretty: pretty || text };
  }).filter(r => r !== null);
})()`;

const FAST_MS = 450;
const SLOW_MS = 1500;

interface Row { name?: unknown; active?: unknown; you?: unknown; text?: unknown; pretty?: unknown }

function toAgents(v: unknown, active: string | null): DeskAgent[] {
  const out: DeskAgent[] = [];
  const seen = new Set<string>();
  if (active !== null) {
    seen.add(active);
    out.push({ name: active, active: true });
  }
  for (const r of Array.isArray(v) ? v : []) {
    if (typeof r !== "object" || r === null) continue;
    const { name } = r as Row;
    if (typeof name !== "string" || seen.has(name)) continue;
    seen.add(name);
    out.push({ name, active: false });
  }
  return out;
}

function toMsgs(v: unknown): DeskMsg[] {
  const out: DeskMsg[] = [];
  for (const r of Array.isArray(v) ? v : []) {
    if (typeof r !== "object" || r === null) continue;
    const { you, text, pretty } = r as Row;
    if (typeof text !== "string" || !text) continue;
    out.push({ you: you === true, text, pretty: typeof pretty === "string" && pretty ? pretty : text });
  }
  return out;
}

export class Session {
  private cdp: Cdp | null = null;
  private snap: Snapshot = {
    seq: 0, agents: [], active: null, msgs: [], busy: false, error: "connecting…",
    stage: null, working: null, endpoint: cdpEndpoint(),
  };
  private lastJson = "";
  private subs = new Set<(s: Snapshot) => void>();
  private watch: ReplyWatch | null = null;
  private sentAt = 0;
  private row: number | null = null;
  private stopped = false;
  private chain: Promise<unknown> = Promise.resolve();
  private wake: (() => void) | null = null;

  get current(): Snapshot { return this.snap; }

  subscribe(fn: (s: Snapshot) => void): () => void {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  }

  /** Run `job` after every earlier send/open: composer and roster are single-user. */
  private serial<T>(job: () => Promise<T>): Promise<T> {
    const run = this.chain.then(job, job);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private publish() {
    const { seq: _seq, ...rest } = this.snap;
    const json = JSON.stringify(rest);
    if (json === this.lastJson) return;
    this.lastJson = json;
    this.snap = { ...this.snap, seq: this.snap.seq + 1 };
    for (const fn of this.subs) fn(this.snap);
  }

  async start(): Promise<void> {
    void this.loop();
  }

  stop() {
    this.stopped = true;
    this.wake?.();
    this.cdp?.close();
  }

  private async loop() {
    while (!this.stopped) {
      await this.poll();
      const ms = this.watch || this.snap.working ? FAST_MS : SLOW_MS;
      await new Promise<void>((resolve) => {
        const t = setTimeout(resolve, ms);
        this.wake = () => { clearTimeout(t); resolve(); };
      });
    }
  }

  private async poll() {
    try {
      this.cdp ??= await Cdp.connect();
      const cdp = this.cdp;
      const [activeRaw, agentsRaw, rowsRaw, busyRaw] = await Promise.all([
        cdp.ev<unknown>(activeAgentExpr), cdp.ev<unknown>(agentsExpr),
        cdp.ev<unknown>(deskReadExpr), cdp.ev<unknown>(busyExpr),
      ]);
      const active = typeof activeRaw === "string" ? activeRaw : null;
      const msgs = toMsgs(rowsRaw);
      const shown = this.snap.active;
      if (shown !== null && active !== shown) { // the reply we waited for belongs to another conversation
        this.watch = null;
        this.snap.stage = null;
      }
      this.snap = {
        ...this.snap, agents: toAgents(agentsRaw, active), active, msgs, busy: busyRaw === true, error: null,
        endpoint: cdpEndpoint(),
      };
      this.track(msgs, busyRaw === true);
    } catch (e) {
      this.cdp?.close();
      this.cdp = null;
      this.snap = { ...this.snap, error: e instanceof Error ? e.message : String(e), working: null };
    }
    this.publish();
  }

  private track(msgs: DeskMsg[], busy: boolean) {
    if (!this.watch) return;
    const rows: ReplyRow[] = msgs.map(({ you, text }) => ({ you, text }));
    const st: ReplyStage = this.watch.tick(Date.now(), { rows, busy });
    const base = { sentAt: this.sentAt };
    switch (st.kind) {
      case "sending": this.snap.stage = { kind: "sending", ...base }; break;
      case "sent": this.row = st.row; this.snap.stage = { kind: "sent", ...base, row: this.row }; break;
      case "waiting": this.snap.stage = { kind: "waiting", ...base, row: this.row }; break;
      case "reply":
        this.snap.stage = { kind: "reply", ...base, row: this.row, elapsedS: st.elapsedS };
        this.watch = null;
        break;
      case "stalled":
        this.snap.stage = { kind: "stalled", ...base, row: this.row, elapsedS: st.elapsedS, lastRow: st.lastRow };
        this.watch = null;
        break;
    }
  }

  private requireCdp(): Cdp {
    if (!this.cdp) throw new Error(this.snap.error ?? "Grok Bot is not connected");
    return this.cdp;
  }

  /** Send into the open conversation; resolves once the app took the message. */
  send(text: string): Promise<void> {
    return this.serial(async () => {
      const cdp = this.requireCdp();
      this.snap = { ...this.snap, working: "send" };
      this.publish();
      try {
        // sendExpr types into the app's composer: never mix our text with a draft typed there
        if (await cdp.ev<string | null>(draftExpr)) {
          throw new Error("Grok Bot's composer holds a draft — send or clear it in the app first");
        }
        const baseline: ReplyRow[] = this.snap.msgs.map(({ you, text: t }) => ({ you, text: t }));
        const res = await cdp.ev<unknown>(sendExpr(text));
        const out = typeof res === "object" && res !== null ? (res as { sent?: unknown; reason?: unknown }) : {};
        if (out.sent !== true) throw new Error(String(out.reason ?? "send failed"));
        this.sentAt = Date.now();
        this.row = null;
        this.watch = new ReplyWatch(text, baseline, DEFAULT_TIMEOUT_S * 1000, this.sentAt);
        this.snap.stage = { kind: "sending", sentAt: this.sentAt };
      } finally {
        this.snap = { ...this.snap, working: null };
        this.publish();
        this.wake?.();
      }
    });
  }

  /** Open a conversation with a trusted click (in-page clicks are ignored by the app). */
  open(name: string): Promise<void> {
    return this.serial(async () => {
      const cdp = this.requireCdp();
      this.snap = { ...this.snap, working: "open" };
      this.publish();
      try {
        const want = name.toLowerCase();
        for (let attempt = 0; attempt < 3; attempt++) { // the roster reorders after a switch: re-derive the row each time
          const res = await cdp.ev<unknown>(rowCenterExpr(name));
          const row = typeof res === "object" && res !== null ? (res as { found?: unknown; x?: unknown; y?: unknown }) : {};
          if (row.found !== true) throw new Error(`no roster agent matches "${name}"`);
          if (typeof row.x !== "number" || typeof row.y !== "number") throw new Error(`could not open ${name}`);
          await cdp.clickAt(row.x, row.y);
          await Bun.sleep(900);
          const active = await cdp.ev<string | null>(activeAgentExpr);
          if (active?.toLowerCase().startsWith(want)) return;
        }
        throw new Error(`click did not switch to ${name}`);
      } finally {
        this.snap = { ...this.snap, working: null };
        this.publish();
        this.wake?.();
      }
    });
  }
}
