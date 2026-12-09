/**
 * maw grokbot delete — permanently delete Grok Bot agents (bot + chat history).
 *
 * Same route a person takes, with trusted input (synthetic clicks are ignored app-wide):
 *   right-click the roster row → "Delete" in the context menu → red "Delete" in the
 *   'Delete "<name>"' confirm dialog → wait until the row is gone.
 * Rows are addressed by data-agent-id, so duplicate names ("New Bot" x3) each get deleted.
 * Without --yes it only lists what it would delete.
 */
import { Cdp } from "../lib/cdp";
import type { CommandMeta } from "../lib/command-types";

export const meta: CommandMeta = {
  name: "delete",
  help: "delete <name|id>... [--all] [--yes]   delete agents for good (dry run without --yes)",
};

// list rows only, on purpose: --all must never reach a pinned agent
const ROW = ".sand-agents-list__list [data-agent-id]";
interface Row { id: string; name: string }
interface Pt { x: number; y: number }

const rowsExpr = `JSON.stringify([...document.querySelectorAll(${JSON.stringify(ROW)})].map(b => ({
  id: b.getAttribute("data-agent-id"), name: (b.getAttribute("aria-label") || b.textContent || "").split(",")[0].trim() })))`;

const rowCenter = (id: string) => `(() => {
  const b = document.querySelector(${JSON.stringify(ROW)} + '[data-agent-id=${JSON.stringify(id)}]');
  if (!b) return null; b.scrollIntoView({ block: "center" });
  const r = b.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
})()`;

// a visible leaf whose whole text is exactly `text`; inDialog=true → only inside the confirm dialog
const leafCenter = (text: string, inDialog: boolean) => `(() => {
  const dlg = [...document.querySelectorAll("*")].find(e => e.offsetParent && e.children.length === 0 && /^Delete \\u201c/.test((e.innerText || "").trim()));
  const scope = ${inDialog} ? (dlg ? dlg.closest("div:has(button)") || document : null) : document;
  if (!scope) return null;
  const pool = ${inDialog} ? [...scope.querySelectorAll("button")] : [...scope.querySelectorAll("*")].filter(e => e.children.length === 0);
  const e = pool.find(e => e.offsetParent && (e.innerText || "").trim() === ${JSON.stringify(text)});
  if (!e) return null; const r = e.getBoundingClientRect();
  return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
})()`;

// the confirm dialog's title, e.g. 'Delete “test”' — must name the row we right-clicked
const dialogTitleExpr = `(() => { const e = [...document.querySelectorAll("*")].find(e => e.offsetParent && e.children.length === 0 && /^Delete \\u201c/.test((e.innerText || "").trim())); return e ? e.innerText.trim() : null; })()`;

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function waitFor<T>(f: () => Promise<T | null>, ms: number): Promise<T | null> {
  for (let t = 0; t < ms; t += 200) { const v = await f(); if (v) return v; await sleep(200); }
  return null;
}

export async function run(log: (s: string) => void, args: string[]) {
  const yes = args.includes("--yes"), all = args.includes("--all");
  const wants = args.slice(1).filter(a => !a.startsWith("--"));
  if (!all && wants.length === 0) throw new Error("usage: maw grokbot delete <name|id>... [--all] [--yes]");
  const cdp = await Cdp.connect();
  try {
    const rows: Row[] = JSON.parse(await cdp.ev<string>(rowsExpr));
    const targets = all ? rows : rows.filter(r => wants.some(w => r.id === w || r.name.toLowerCase() === w.toLowerCase()));
    const missing = wants.filter(w => !rows.some(r => r.id === w || r.name.toLowerCase() === w.toLowerCase()));
    for (const m of missing) log(`no agent named or with id "${m}"`);
    if (targets.length === 0) { log("nothing to delete"); return missing.length ? 1 : 0; }
    if (!yes) {
      log(`would delete ${targets.length} (rerun with --yes):`);
      for (const t of targets) log(`  ${t.id.slice(0, 8)}  ${t.name}`);
      return 0;
    }
    let ok = 0, fail = 0;
    for (const t of targets) {
      const tag = `${t.name} (${t.id.slice(0, 8)})`;
      const at = await cdp.ev<Pt | null>(rowCenter(t.id));
      if (!at) { log(`gone already: ${tag}`); continue; }
      await cdp.rightClickAt(at.x, at.y);
      const item = await waitFor(() => cdp.ev<Pt | null>(leafCenter("Delete", false)), 3000);
      if (!item) { log(`no "Delete" in the menu, skipped: ${tag}`); await cdp.press("Escape"); fail++; continue; }
      await cdp.clickAt(item.x, item.y);
      const confirm = await waitFor(() => cdp.ev<Pt | null>(leafCenter("Delete", true)), 4000);
      if (!confirm) { log(`confirm dialog did not open, skipped: ${tag}`); fail++; continue; }
      // the list re-renders after every delete: never confirm a dialog that names another bot
      const title = await cdp.ev<string | null>(dialogTitleExpr);
      const want = t.name.length > 40 ? t.name.slice(0, 40) : t.name;
      if (!title || !title.includes(want)) {
        log(`dialog names ${JSON.stringify(title)}, not "${t.name}" — cancelled: ${tag}`);
        const cancel = await cdp.ev<Pt | null>(leafCenter("Cancel", true));
        if (cancel) await cdp.clickAt(cancel.x, cancel.y);
        fail++; continue;
      }
      await cdp.clickAt(confirm.x, confirm.y);
      const gone = await waitFor(async () => ((await cdp.ev<Pt | null>(rowCenter(t.id))) ? null : true), 10000);
      if (gone) { log(`deleted ${tag}`); ok++; } else { log(`still listed after 10 s: ${tag}`); fail++; }
      await sleep(600);
    }
    log(`done: ${ok} deleted, ${fail} failed`);
    return fail ? 1 : 0;
  } finally {
    cdp.close();
  }
}
