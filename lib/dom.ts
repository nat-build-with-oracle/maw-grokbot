/**
 * Page-side DOM expressions, kept in one place so a Grok Bot update only
 * touches this file. Selectors verified against Grok Bot 1.3.0 (Electron
 * 43.8.9) on 2026-11-28.
 *
 *   composer   div.tiptap.ProseMirror.sand-prompt-field (contenteditable)
 *   send       button[aria-label="Send message"]
 *   transcript .sand-virtual-transcript__row.sand-transcript-row
 *   text       .sand-message-prose
 *   roster     .sand-pinned-grid__tiles [data-agent-id] (pinned cards, sidebar
 *              top) then .sand-agents-list__list [data-agent-id]; pinned grid
 *              verified Grok Bot 1.9.0, 2026-12-09; name = first comma part of
 *              aria-label ("Relic5, Unread activity") — role/aria attrs come and
 *              go with app state, so never key on them
 */

const COMPOSER = ".ProseMirror.sand-prompt-field";
const SEND_BTN = 'button[aria-label="Send message"]';
const ROW = ".sand-transcript-row";

/** A modal dialog: Grok Bot ≤1.3 used role=dialog, 1.4.0 uses aria-modal=true (2026-12-01). */
export const MODAL_SEL = "[role=dialog],[aria-modal=true]";

const ROSTER_ROW = [".sand-pinned-grid__tiles [data-agent-id]", ".sand-agents-list__list [data-agent-id]"];
/** roster rows, pinned cards first: one query per selector, since a selector list returns document order */
export const rosterRowsExpr = `${JSON.stringify(ROSTER_ROW)}.flatMap(sel => [...document.querySelectorAll(sel)])`;
/** active agent name from the chat header */
export const activeAgentExpr = `(() => {
  // the app's own title is "Grok Bot" — but so is one agent. A header text that is a
  // roster name is an agent, whatever it says; anything else called "Grok Bot" is the app.
  const names = new Set(${rosterRowsExpr}
    .map(b => (b.getAttribute("aria-label") || b.textContent.trim()).split(",")[0].trim()));
  // the chat panel's own header: scope from the details button upward
  const panel = [...document.querySelectorAll("button")]
    .find(b => b.getAttribute("aria-label") === "View conversation details");
  if (panel) {
    let scope = panel.closest("div");
    for (let i = 0; i < 4 && scope; i++) {
      for (const el of scope.querySelectorAll("h1,h2,h3,[class*=title],[class*=name]")) {
        const t = el.textContent.trim();
        if (t && t.length <= 80 && (names.has(t) || !/grok bot/i.test(t))) return t;
      }
      scope = scope.parentElement;
    }
  }
  for (const sel of ['[class*="agentName"]', 'h1', 'h2', '[class*="title"]']) {
    for (const el of document.querySelectorAll(sel)) {
      const t = el.textContent.trim();
      if (t && t.length <= 80 && !/grok bot/i.test(t)) return t;
    }
  }
  return null;
})()`;

/** roster rows, active one marked (row flag unreliable — header wins in consumers) */
export const agentsExpr = `(() => {
  const nameOf = (b) => {
    const label = b.getAttribute("aria-label") || b.textContent.trim();
    return label.split(",")[0].trim();
  };
  const seen = new Map();
  for (const b of ${rosterRowsExpr}) {
    const name = nameOf(b);
    if (!name || name.length > 60) continue;
    if (!seen.has(name)) seen.set(name, b.getAttribute("aria-selected") === "true");
  }
  return [...seen].map(([name, active]) => ({ name, active }));
})()`;

/** click the roster row of `name` (prefix match); returns true when clicked */
export const openExpr = (name: string) => `(() => {
  const nameOf = (b) => {
    const label = b.getAttribute("aria-label") || b.textContent.trim();
    return label.split(",")[0].trim();
  };
  const rows = ${rosterRowsExpr};
  const row = rows.find(b => nameOf(b).toLowerCase().startsWith(${JSON.stringify(name.toLowerCase())}));
  if (!row) return { clicked: false, known: [...new Set(rows.map(nameOf))] };
  row.click();
  return { clicked: true };
})()`;
/**
 * Center coordinates of the roster row for `name`, scrolled into view — for a
 * trusted Input-domain click. In-page synthetic clicks (openExpr) do NOT
 * switch conversations; real input events do (verified 2026-11-28).
 */
export const rowCenterExpr = (name: string) => `(() => {
  const nameOf = (b) => {
    const label = b.getAttribute("aria-label") || b.textContent.trim();
    return label.split(",")[0].trim();
  };
  const rows = ${rosterRowsExpr};
  const row = rows.find(b => nameOf(b).toLowerCase().startsWith(${JSON.stringify(name.toLowerCase())}));
  if (!row) return { found: false, known: [...new Set(rows.map(nameOf))] };
  row.scrollIntoView({ block: "center" });
  const r = row.getBoundingClientRect();
  return { found: true, x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
})()`;

/** compose + send one message; returns what happened */
export const sendExpr = (text: string) => `(async () => {
  const ed = document.querySelector(${JSON.stringify(COMPOSER)});
  if (!ed) return { sent: false, reason: "composer not found" };
  ed.focus();
  // one insertText per line, a paragraph between: insertText alone drops line breaks in this editor,
  // and insertParagraph adds a line without sending (verified 2026-12-01)
  ${JSON.stringify(text.split(/\r?\n/))}.forEach((line, i) => {
    if (i > 0) document.execCommand("insertParagraph");
    if (line) document.execCommand("insertText", false, line);
  });
  // the send button renders a React tick after the input event — wait for it
  const btn = await new Promise((resolve) => {
    const t0 = Date.now();
    const look = () => {
      const b = document.querySelector(${JSON.stringify(SEND_BTN)});
      if (b) return resolve(b);
      if (Date.now() - t0 > 3000) return resolve(null);
      setTimeout(look, 100);
    };
    look();
  });
  if (!btn) return { sent: false, reason: "send button not found (text left as draft)" };
  if (btn.disabled || btn.getAttribute("aria-disabled") === "true")
    return { sent: false, reason: "send button disabled (text left as draft)" };
  btn.click();
  await new Promise((r) => setTimeout(r, 150));
  return { sent: ed.textContent.trim() === "" };
})()`;

export interface TranscriptRow { you: boolean; text: string }

/** read the transcript rows (oldest → newest), user rows marked */
export const readExpr = `(() => {
  return [...document.querySelectorAll(${JSON.stringify(ROW)})].map(r => {
    const you = [...r.querySelectorAll("*")].some(el => el.children.length === 0 && el.textContent.trim() === "You");
    const prose = r.querySelector(".sand-message-prose");
    if (!prose && !you) return null; // date separators, headers, load-more rows
    const text = (prose ?? r).textContent.trim();
    if (!text || /^(today|yesterday)\\b.*\\d{1,2}:\\d{2}\\s*(am|pm)?$/i.test(text)) return null;
    return { you, text };
  }).filter(r => r !== null);
})()`;

/** composer draft text (empty string when clean) */
export const draftExpr = `(() => {
  const ed = document.querySelector(${JSON.stringify(COMPOSER)});
  return ed ? ed.textContent.trim() : null;
})()`;

/**
 * Every sidebar row as { id, name, state, preview } — read-only, works for agents that are not open.
 * aria-label is "<name>[, <state>]" (state seen 2026-12-02: "Working", "Unread activity");
 * the row text is the name followed by the newest message, or "Draft: …" when the composer holds text.
 */
export const rosterStateExpr = `(() => [...document.querySelectorAll(${JSON.stringify(ROSTER_ROW)})].map(b => {
  const label = b.getAttribute("aria-label") || "";
  const i = label.indexOf(",");
  const name = (i >= 0 ? label.slice(0, i) : label).trim();
  const text = (b.textContent || "").trim();
  return { id: b.getAttribute("data-agent-id") || "", name, state: i >= 0 ? label.slice(i + 1).trim() : "",
    preview: text.startsWith(name) ? text.slice(name.length).trim() : text };
}))()`;
