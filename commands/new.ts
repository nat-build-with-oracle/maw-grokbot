/**
 * maw grokbot new <name> [--soul "<text>" | --soul-file <path>] — create a Grok Bot agent.
 *
 * Grok Bot 1.3.0's create dialog has only a name (and avatar); there is no instructions
 * field anywhere in the app (docs on branch wip/grokbot-new). So --soul is sent as the
 * bot's FIRST message, which is how a person would brief it.
 * Route, trusted input only (synthetic clicks/keys are ignored app-wide):
 *   header "New Bot" → click "Bot name" → Cmd+A → insertText → Create → wait for the bot
 *   to be the active conversation → (optional) send the soul.
 */
import { Cdp } from "../lib/cdp";
import { MODAL_SEL, rosterRowsExpr, sendExpr } from "../lib/dom";
import { flagValue, oracleName, positionals } from "../lib/names";
import type { CommandMeta } from "../lib/command-types";

export const meta: CommandMeta = {
  name: "new",
  help: "new <name> [--oracle] [--soul <text> | --soul-file <path>]   create a bot, brief it (--oracle: \"<name> Oracle\")",
};

interface Pt { x: number; y: number }
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function waitFor<T>(f: () => Promise<T | null>, ms: number): Promise<T | null> {
  for (let t = 0; t < ms; t += 200) { const v = await f(); if (v) return v; await sleep(200); }
  return null;
}
const center = (sel: string, filter = "true") => `(() => {
  const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find(e => e.offsetParent && (${filter}));
  if (!e) return null; const r = e.getBoundingClientRect();
  return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
})()`;
const NEW_BTN = center('button[aria-label="New Bot"]', '!e.closest("[data-agent-id]")');
// only the field INSIDE the create modal: an open details panel has its own "Bot name" field,
// and on 1.4.0 the name went there (the modal lost role=dialog) — Create then stayed disabled
const NAME_IN = center('input[aria-label="Bot name"]', `!!e.closest(${JSON.stringify(MODAL_SEL)})`);
const CREATE = center("button", `!!e.closest(${JSON.stringify(MODAL_SEL)}) && /^create$/i.test(e.innerText.trim()) && !e.disabled`);
export const ROW_NAMES = `${rosterRowsExpr}.map(b => (b.getAttribute("aria-label") || "").split(",")[0].trim())`;
const headerHas = (name: string) => `[...document.querySelectorAll("*")].some(e => e.offsetParent && e.children.length === 0 && (e.textContent || "").trim() === ${JSON.stringify(name)} && e.getBoundingClientRect().top < 90)`;

export async function run(log: (s: string) => void, args: string[]) {
  const raw = positionals(args, ["--soul", "--soul-file"])[0];
  if (!raw) throw new Error('usage: maw grokbot new <name> [--oracle] [--soul "<text>" | --soul-file <path>]');
  const name = args.includes("--oracle") ? oracleName(raw) : raw.trim();
  const soulFile = flagValue(args, "--soul-file");
  const soul = soulFile ? (await Bun.file(soulFile).text()).trim() : flagValue(args, "--soul");
  const cdp = await Cdp.connect();
  try {
    const before: string[] = await cdp.ev<string[]>(ROW_NAMES);
    if (before.includes(name)) { log(`exists already: ${name} (not creating a second one)`); return 1; }
    // the header button and the sidebar "+" come and go with the window width and re-renders;
    // one look was not enough (2026-12-01: "no New Bot button visible" with the "+" on screen)
    const btn = await waitFor(() => cdp.ev<Pt | null>(NEW_BTN), 5000);
    if (!btn) throw new Error('no "New Bot" button visible after 5 s');
    await cdp.clickAt(btn.x, btn.y);
    const input = await waitFor(() => cdp.ev<Pt | null>(NAME_IN), 4000);
    if (!input) throw new Error("create dialog did not open (no Bot name field)");
    await cdp.clickAt(input.x, input.y);
    await cdp.selectAll();
    await cdp.insertText(name);
    const create = await waitFor(() => cdp.ev<Pt | null>(CREATE), 3000);
    if (!create) throw new Error("Create stayed disabled after typing the name");
    await cdp.clickAt(create.x, create.y);
    const made = await waitFor(async () => {
      const rows: string[] = await cdp.ev<string[]>(ROW_NAMES);
      return rows.includes(name) || (await cdp.ev<boolean>(headerHas(name))) ? true : null;
    }, 10000);
    if (!made) throw new Error(`"${name}" did not appear after Create`);
    log(`created: ${name}`);
    if (soul) {
      // a brand-new chat mounts its composer late: typing too early is lost (seen 2026-12-01).
      // Wait, then retry while the draft is still empty.
      let res: { sent?: unknown; reason?: unknown } | null = null;
      for (let i = 0; i < 3 && res?.sent !== true; i++) {
        await sleep(1500);
        res = await cdp.ev<{ sent?: unknown; reason?: unknown }>(sendExpr(soul));
      }
      if (res?.sent !== true) throw new Error(`created, but the first message failed: ${String(res?.reason ?? "?")}`);
      log(`briefed ${name}: ${soul.slice(0, 100)}${soul.length > 100 ? "…" : ""}`);
    }
  } finally {
    cdp.close();
  }
}
