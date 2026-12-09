/**
 * maw grokbot avatar <name> <image> | --shape <s> --color <c> | --reset — set a bot's avatar.
 *
 * Details panel → "Edit Bot avatar" opens the Avatar editor (tabs Bot · Generate · Upload · Reset).
 *   image: Upload tab → the file is DROPPED onto "Drag, drop, or paste an image" with
 *          Input.dispatchDragEvent (no OS file dialog) → "Set avatar".
 *   --shape/--color: Bot tab → "<shape> character shape" / "<Color> character color".
 *   --reset: the editor's Reset.
 * Checks the details panel names the bot before touching it.
 */
import { resolve } from "node:path";
import { Cdp } from "../lib/cdp";
import { rowCenterExpr } from "../lib/dom";
import { flagValue, positionals } from "../lib/names";
import type { CommandMeta } from "../lib/command-types";

export const SHAPES = ["blob", "cloud", "square", "sparkle", "clover", "heart", "flower", "teardrop", "tablet", "wedge", "house", "star", "hex"];
export const COLORS = ["Black", "Brown", "Red", "Orange", "Yellow", "Green", "Cyan", "Blue", "Violet", "Magenta", "Gray"];

export const meta: CommandMeta = {
  name: "avatar",
  help: "avatar <name> <image> | --shape <s> --color <c> | --reset   set a bot's avatar",
};

interface Pt { x: number; y: number }
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function waitFor<T>(f: () => Promise<T | null>, ms: number): Promise<T | null> {
  for (let t = 0; t < ms; t += 200) { const v = await f(); if (v) return v; await sleep(200); }
  return null;
}
const at = (find: string) => `(() => { const e = ${find}; if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`;
const byLabel = (label: string) => at(`[...document.querySelectorAll('[aria-label=${JSON.stringify(label)}]')].find(e => e.offsetParent)`);
const EDITOR = `[...document.querySelectorAll('[aria-label="Avatar editor"]')].find(e => e.offsetParent)`;
const inEditor = (text: string, leaf = false) => at(`(() => { const ed = ${EDITOR}; if (!ed) return null; return [...ed.querySelectorAll(${leaf ? '"*"' : '"button"'})].find(e => e.offsetParent && ${leaf ? "e.children.length === 0 &&" : ""} (e.innerText || "").trim() === ${JSON.stringify(text)}); })()`);
const DROP_ZONE = at(`(() => { const ed = ${EDITOR}; return ed && [...ed.querySelectorAll("*")].find(e => e.offsetParent && e.children.length === 0 && /^Drag, drop/.test(e.innerText || "")); })()`);
const NAME_VALUE = `(() => { const e = [...document.querySelectorAll('input[aria-label="Bot name"]')].find(e => e.offsetParent && !e.closest("[role=dialog],[aria-modal=true]")); return e ? e.value : null; })()`;

// list rows only: the photo check below reads the list row, so pinned cards are not handled yet
const listRow = (name: string) => `[...document.querySelectorAll(".sand-agents-list__list [data-agent-id]")].find(b => (b.getAttribute("aria-label") || "").split(",")[0].trim().toLowerCase() === ${JSON.stringify(name.toLowerCase())})`;
const inList = (name: string) => `!!${listRow(name)}`;
// what the roster row shows for this bot: an uploaded photo is sand-avatar://photo/…, a character is an inline SVG
const rowAvatarSrc = (name: string) => `(() => { const b = ${listRow(name)}; const i = b && b.querySelector("img"); return i ? i.src : null; })()`;
export const isPhoto = (src: string | null | undefined) => !!src && src.startsWith("sand-avatar://photo/");

export function pickShape(s: string | undefined): string | undefined {
  return s === undefined ? undefined : SHAPES.find(x => x === s.toLowerCase());
}
export function pickColor(c: string | undefined): string | undefined {
  return c === undefined ? undefined : COLORS.find(x => x.toLowerCase() === c.toLowerCase());
}

export async function run(log: (s: string) => void, args: string[]) {
  const [name, image] = positionals(args, ["--shape", "--color"]);
  const shapeArg = flagValue(args, "--shape"), colorArg = flagValue(args, "--color"), reset = args.includes("--reset");
  const shape = pickShape(shapeArg), color = pickColor(colorArg);
  if (!name || (!image && !shapeArg && !colorArg && !reset)) throw new Error(meta.help);
  if (shapeArg && !shape) throw new Error(`--shape must be one of: ${SHAPES.join(", ")}`);
  if (colorArg && !color) throw new Error(`--color must be one of: ${COLORS.join(", ")}`);
  const file = image ? resolve(image) : undefined;
  if (file && !(await Bun.file(file).exists())) throw new Error(`no such image: ${file}`);

  const cdp = await Cdp.connect();
  try {
    if (!(await cdp.ev<boolean>(inList(name)))) throw new Error(`no bot named "${name}"`);
    const row = await cdp.ev<{ found?: boolean; x?: number; y?: number }>(rowCenterExpr(name));
    if (!row?.found || typeof row.x !== "number" || typeof row.y !== "number") throw new Error(`no bot named "${name}"`);
    await cdp.clickAt(row.x, row.y);
    await sleep(1000);
    if ((await cdp.ev<string | null>(NAME_VALUE)) === null) {
      const det = await waitFor(() => cdp.ev<Pt | null>(byLabel("View conversation details")), 3000);
      if (!det) throw new Error('no "View conversation details" button');
      await cdp.clickAt(det.x, det.y);
      await waitFor(async () => ((await cdp.ev<string | null>(NAME_VALUE)) !== null ? true : null), 3000);
    }
    const shown = await cdp.ev<string | null>(NAME_VALUE);
    if (shown?.toLowerCase() !== name.toLowerCase()) throw new Error(`details panel shows "${shown}", not "${name}" — refusing`);
    const edit = await waitFor(() => cdp.ev<Pt | null>(byLabel("Edit Bot avatar")), 3000);
    if (!edit) throw new Error('no "Edit Bot avatar" control');
    await cdp.clickAt(edit.x, edit.y);
    if (!(await waitFor(() => cdp.ev<boolean>(`!!(${EDITOR})`).then(v => v || null), 3000))) throw new Error("avatar editor did not open");

    if (reset) {
      const r = await cdp.ev<Pt | null>(inEditor("Reset"));
      if (!r) throw new Error('no "Reset" in the avatar editor');
      await cdp.clickAt(r.x, r.y);
      log(`avatar reset: ${name}`);
    } else if (file) {
      const tab = await cdp.ev<Pt | null>(inEditor("Upload"));
      if (!tab) throw new Error('no "Upload" tab');
      await cdp.clickAt(tab.x, tab.y);
      const zone = await waitFor(() => cdp.ev<Pt | null>(DROP_ZONE), 3000);
      if (!zone) throw new Error("no drop zone in the Upload tab");
      await cdp.dropFiles(zone.x, zone.y, [file]);
      const set = await waitFor(() => cdp.ev<Pt | null>(inEditor("Set avatar")), 5000);
      if (!set) throw new Error('image was not accepted ("Set avatar" never appeared)');
      await cdp.clickAt(set.x, set.y);
      log(`avatar set: ${name} ← ${file}`);
    } else {
      // an uploaded photo stays on top of the Bot tab's shape/colour (2026-12-01: Calliope kept its
      // photo while the command said "heart Violet"), so clear it with Reset first
      if (isPhoto(await cdp.ev<string | null>(rowAvatarSrc(name)))) {
        const r = await cdp.ev<Pt | null>(inEditor("Reset"));
        if (!r) throw new Error('the bot has a photo avatar and there is no "Reset" to clear it');
        await cdp.clickAt(r.x, r.y);
        await sleep(1200);
        if (!(await cdp.ev<boolean>(`!!(${EDITOR})`))) {
          const again = await waitFor(() => cdp.ev<Pt | null>(byLabel("Edit Bot avatar")), 3000);
          if (again) { await cdp.clickAt(again.x, again.y); await sleep(800); }
        }
      }
      const tab = await cdp.ev<Pt | null>(inEditor("Bot"));
      if (tab) await cdp.clickAt(tab.x, tab.y);
      await sleep(400);
      for (const label of [shape && `${shape} character shape`, color && `${color} character color`]) {
        if (!label) continue;
        const p = await waitFor(() => cdp.ev<Pt | null>(byLabel(label)), 2000);
        if (!p) throw new Error(`no "${label}" in the avatar editor`);
        await cdp.clickAt(p.x, p.y);
        await sleep(400);
      }
      await sleep(1200);
      if (isPhoto(await cdp.ev<string | null>(rowAvatarSrc(name)))) throw new Error(`the photo avatar is still showing for "${name}" — shape/colour not applied`);
      log(`avatar: ${name} → ${[shape, color].filter(Boolean).join(" ")}`);
    }
    await sleep(800);
    if (await cdp.ev<boolean>(`!!(${EDITOR})`)) await cdp.press("Escape");
  } finally {
    cdp.close();
  }
}
