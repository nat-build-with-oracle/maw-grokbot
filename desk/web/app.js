/* Grok Desk front end — plain DOM, no build. State arrives over SSE from the
   desk server; the only things sent back are send and open. */
"use strict";

const TOKEN = document.querySelector('meta[name="desk-token"]').content;
const $ = (id) => document.getElementById(id);
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

/* ── icons (Lucide, ISC) ─────────────────────────────── */
function icon(name, cls = "") {
  const inner = (window.ICONS || {})[name] || "";
  return `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true">${inner}</svg>`;
}
function paintIcons(root = document) {
  for (const el of root.querySelectorAll("[data-icon]")) {
    if (!el.firstChild) el.innerHTML = icon(el.dataset.icon);
  }
}
paintIcons();

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const hue = (name) => { let h = 0; for (const c of name) h = (h * 31 + c.codePointAt(0)) % 360; return h; };
const initial = (name) => ([...name.trim()][0] || "?").toUpperCase();
const badge = (name, sm = false) => `<span class="mono-badge${sm ? " sm" : ""}" style="--h:${hue(name)}">${esc(initial(name))}</span>`;

/* ── tiny markdown: what the app's prose really contains ── */
function inline(s) {
  let out = esc(s);
  out = out.replace(/`([^`\n]+)`/g, "<code>$1</code>");
  out = out.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
  out = out.replace(/(https?:\/\/[^\s<)]+[^\s<).,;:!?])/g, '<a href="$1" target="_blank" rel="noopener noreferrer">$1</a>');
  return out;
}
function md(src) {
  const lines = src.replace(/\r/g, "").split("\n");
  let html = "";
  let i = 0;
  const para = [];
  const flush = () => { if (para.length) { html += `<p>${para.map(inline).join("<br>")}</p>`; para.length = 0; } };
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      flush();
      const code = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i++]);
      i++;
      html += `<pre><code>${esc(code.join("\n"))}</code></pre>`;
      continue;
    }
    if (!line.trim()) { flush(); i++; continue; }
    const h = /^#{1,4}\s+(.*)/.exec(line);
    if (h) { flush(); html += `<p class="h">${inline(h[1])}</p>`; i++; continue; }
    if (line.includes("\t")) { // innerText renders table cells tab-separated
      flush();
      const rows = [];
      while (i < lines.length && lines[i].includes("\t")) rows.push(lines[i++].split("\t"));
      html += `<table>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c.trim())}</td>`).join("")}</tr>`).join("")}</table>`;
      continue;
    }
    const li = /^\s*([-*•]|\d+[.)])\s+(.*)/.exec(line);
    if (li) {
      flush();
      const ordered = /\d/.test(li[1]);
      const items = [];
      while (i < lines.length) {
        const m = /^\s*([-*•]|\d+[.)])\s+(.*)/.exec(lines[i]);
        if (!m || /\d/.test(m[1]) !== ordered) break;
        items.push(m[2]);
        i++;
      }
      html += `<${ordered ? "ol" : "ul"}>${items.map((t) => `<li>${inline(t)}</li>`).join("")}</${ordered ? "ol" : "ul"}>`;
      continue;
    }
    para.push(line);
    i++;
  }
  flush();
  return html;
}

/* ── state ───────────────────────────────────────────── */
let snap = null;
let filter = "";
let pendingOpen = null;
let primedFor = null; // conversation whose first read has landed: messages after it stream in
let stickToBottom = true;
const nodes = new Map(); // message id → { el, prose, target, shown, stream }

/* ── sidebar ─────────────────────────────────────────── */
let agentsKey = "";
function renderAgents() {
  const all = snap.agents;
  const q = filter.trim().toLowerCase();
  const list = q ? all.filter((a) => a.name.toLowerCase().includes(q)) : all;
  const key = JSON.stringify([list, snap.active, pendingOpen, q]);
  $("agent-count").textContent = String(all.length || "");
  if (key === agentsKey) return;
  agentsKey = key;
  const ul = $("agents");
  if (!list.length) {
    ul.innerHTML = `<li class="none">${all.length ? "No agent matches." : snap.error ? "" : "Reading the sidebar…"}</li>`;
    return;
  }
  ul.innerHTML = list.map((a) => {
    const here = a.name === snap.active;
    const opening = a.name === pendingOpen && snap.working === "open";
    const mark = opening ? `<span class="mark">${icon("loader-circle", "spin")}</span>` : here ? `<span class="mark live" title="Open in Grok Bot"></span>` : "";
    return `<li class="agent" role="option" aria-selected="${here}" data-name="${esc(a.name)}" tabindex="-1">${badge(a.name)}<span class="nm">${esc(a.name)}</span>${mark}</li>`;
  }).join("");
}
$("agents").addEventListener("click", (e) => {
  const li = e.target.closest(".agent");
  if (li) openAgent(li.dataset.name);
});

async function openAgent(name) {
  if (name === snap.active || snap.working) return;
  pendingOpen = name;
  agentsKey = "";
  renderAgents();
  const r = await post("/api/open", { name });
  pendingOpen = null;
  agentsKey = "";
  if (!r.ok) toast(r.error);
  render();
}

/* connection footer + header */
function renderChrome() {
  const down = !!snap.error;
  const foot = $("conn");
  foot.className = `side-foot${down ? " down" : ""}`;
  foot.innerHTML = `<span class="dot"></span><span>${down ? "Grok Bot unreachable" : "Connected to Grok Bot"}</span><span class="mono">${esc(snap.endpoint.replace(/^https?:\/\//, ""))}</span>`;
  $("title").textContent = snap.active || "Grok Bot";
  $("subtitle").textContent = down ? "" : snap.active ? `${snap.msgs.length} message${snap.msgs.length === 1 ? "" : "s"} loaded` : "";
  const live = snap.busy && !down;
  $("live").innerHTML = live ? `<span class="on"><span class="pulse"></span>Replying</span>` : "";
}

/* ── transcript ──────────────────────────────────────── */
function msgIds(msgs) {
  const seen = new Map();
  return msgs.map((m) => {
    const base = `${m.you ? "y" : "b"}:${m.text.replace(/[\s`*_~#>]+/g, "").slice(0, 28)}`;
    const n = seen.get(base) || 0;
    seen.set(base, n + 1);
    return `${base}#${n}`;
  });
}

function stateCard(ico, title, body, code) {
  return `<div class="state"><div class="big">${icon(ico)}</div><h2>${title}</h2><p>${body}</p>${code ? `<code>${esc(code)}</code>` : ""}</div>`;
}

function renderTranscript() {
  const host = $("transcript");
  if (snap.error) {
    nodes.clear();
    primedFor = null;
    host.innerHTML = stateCard("unplug", "Grok Bot isn’t reachable",
      `The desk talks to the app over its local debugging port. Start the app with it open and this window reconnects by itself.`, "maw grokbot launch");
    return;
  }
  if (!snap.active && !snap.msgs.length) {
    nodes.clear();
    host.innerHTML = stateCard("bot", "Pick an agent", "Choose a conversation on the left to read and write to it.");
    return;
  }
  host.querySelector(".state")?.remove();

  if (snap.active !== primedFor) { // another conversation: start clean, show what is there in full
    nodes.clear();
    host.innerHTML = "";
  }
  const first = snap.active !== primedFor;
  primedFor = snap.active;

  const ids = msgIds(snap.msgs);
  const keep = new Set(ids);
  for (const [id, n] of nodes) if (!keep.has(id)) { n.el.remove(); nodes.delete(id); }

  let prevEl = null;
  let prevWho = null;
  const lastBot = (() => { for (let i = snap.msgs.length - 1; i >= 0; i--) if (!snap.msgs[i].you) return i; return -1; })();
  snap.msgs.forEach((m, i) => {
    const id = ids[i];
    let n = nodes.get(id);
    if (!n) {
      const el = document.createElement("article");
      const fresh = !first && !reduceMotion;
      el.className = `msg ${m.you ? "you" : "bot"}${fresh ? " enter" : ""}`;
      if (m.you) el.innerHTML = `<div class="bubble"><div class="prose"></div></div>`;
      else el.innerHTML = `<div class="bot-head">${badge(snap.active || "Grok Bot", true)}<span>${esc(snap.active || "Grok Bot")}</span></div><div class="prose"></div>`;
      n = { el, prose: el.querySelector(".prose"), target: "", shown: 0, you: m.you, drawn: -1 };
      // a bot message that appears after the first read streams in; everything older appears whole
      n.shown = (!first && !m.you && !reduceMotion) ? 0 : Infinity;
      nodes.set(id, n);
    }
    n.target = m.pretty;
    n.isLast = i === lastBot;
    const who = m.you ? "you" : "bot";
    n.el.classList.toggle("same-who", prevWho === who && who === "bot");
    n.el.querySelector(".bot-head")?.toggleAttribute("hidden", prevWho === "bot" && who === "bot");
    if (n.el.parentNode !== host || n.el.previousElementSibling !== prevEl) host.insertBefore(n.el, prevEl ? prevEl.nextSibling : host.firstChild);
    prevEl = n.el;
    prevWho = who;
  });
  kick();
}

/* streaming: reveal each target text at a pace that catches up with the app */
let raf = 0;
let lastTs = 0;
function kick() { if (!raf) { lastTs = performance.now(); raf = requestAnimationFrame(frame); } }

function clampCut(text, n) {
  let c = Math.min(n, text.length);
  const code = text.charCodeAt(c - 1);
  if (code >= 0xd800 && code <= 0xdbff) c--; // never split a surrogate pair
  return c;
}
function paint(n) {
  const streaming = n.shown < n.target.length || (n.isLast && snap.busy);
  const cut = n.shown === Infinity ? n.target.length : clampCut(n.target, Math.floor(n.shown));
  const key = `${cut}|${n.target.length}|${streaming}`;
  if (key === n.drawn) return;
  n.drawn = key;
  n.prose.innerHTML = md(n.target.slice(0, cut)) + (streaming && !n.you ? '<span class="caret"></span>' : "");
  if (streaming && !n.you) {
    // the caret sits at the end of the last block
    const caret = n.prose.querySelector(".caret");
    const tail = caret ? caret.previousElementSibling : null;
    if (caret && tail && tail.tagName !== "PRE" && tail.tagName !== "TABLE") tail.appendChild(caret);
  }
}
function frame(ts) {
  raf = 0;
  const dt = Math.min(0.1, (ts - lastTs) / 1000);
  lastTs = ts;
  let active = false;
  for (const n of nodes.values()) {
    if (n.shown !== Infinity && n.shown < n.target.length) {
      const backlog = n.target.length - n.shown;
      n.shown = Math.min(n.target.length, n.shown + Math.min(1500, Math.max(70, backlog * 4.5)) * dt);
      active = true;
    }
    paint(n);
  }
  followBottom();
  // one more frame while any caret still pulses on a busy last message is not needed: CSS animates it
  if (active) raf = requestAnimationFrame(frame);
}

/* scroll: follow the newest text unless the reader scrolled up */
const scroller = $("scroller");
function nearBottom() { return scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 90; }
function followBottom() {
  if (stickToBottom) scroller.scrollTop = scroller.scrollHeight;
  $("jump").hidden = stickToBottom || !snap || !snap.msgs.length;
}
scroller.addEventListener("scroll", () => {
  stickToBottom = nearBottom();
  $("jump").hidden = stickToBottom;
}, { passive: true });
$("jump").addEventListener("click", () => {
  stickToBottom = true;
  scroller.scrollTo({ top: scroller.scrollHeight, behavior: reduceMotion ? "auto" : "smooth" });
  $("jump").hidden = true;
});

/* ── composer + stages ───────────────────────────────── */
const input = $("input");
let sending = false;
function autosize() { input.style.height = "auto"; input.style.height = `${Math.min(input.scrollHeight, 190)}px`; }
function canSend() { return !!snap && !snap.error && !!snap.active && !sending && !snap.working && input.value.trim().length > 0; }
function syncSend() {
  const btn = $("send");
  btn.disabled = !canSend();
  btn.innerHTML = sending ? icon("loader-circle", "spin") : icon("arrow-up");
  input.disabled = !!(snap && snap.error);
  input.placeholder = snap && snap.active ? `Message ${snap.active}…` : "Message the agent…";
}
input.addEventListener("input", () => { autosize(); syncSend(); });
autosize();
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); submit(); }
  if (e.key === "Escape") input.blur();
});
$("composer").addEventListener("submit", (e) => { e.preventDefault(); submit(); });
$("composer").addEventListener("mousedown", (e) => { if (!e.target.closest("button")) { e.preventDefault(); input.focus(); } });

async function submit() {
  if (!canSend()) return;
  const text = input.value.trim();
  sending = true;
  input.value = "";
  autosize();
  stickToBottom = true;
  syncSend();
  const r = await post("/api/send", { text });
  sending = false;
  if (!r.ok) { input.value = text; autosize(); toast(r.error); }
  syncSend();
  input.focus();
}

let toastTimer = 0;
function toast(msg) {
  const el = $("toast");
  el.innerHTML = `${icon("circle-alert", "ico")}<span>${esc(String(msg || "Something went wrong"))}</span>`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 9000);
}

const STEPS = [["Sent", "check"], ["Thinking", "clock"], ["Reply", "message-square-text"]];
let stageKey = "";
function stageProgress(st) {
  // index of the step in progress, and whether it is finished/failed
  switch (st.kind) {
    case "sending": return { at: 0, done: 0, bad: false };
    case "sent": return { at: 1, done: 1, bad: false };
    case "waiting": return { at: 1, done: 1, bad: false };
    case "reply": return { at: 3, done: 3, bad: false };
    default: return { at: 1, done: 1, bad: true };
  }
}
function renderStage() {
  const st = snap.stage;
  const host = $("stage");
  $("composer").classList.toggle("waiting", !!st && (st.kind === "sending" || st.kind === "sent" || st.kind === "waiting"));
  if (!st) { stageKey = ""; host.innerHTML = ""; return; }
  const key = `${st.kind}|${st.row}|${st.sentAt}`;
  if (key === stageKey) return;
  stageKey = key;
  const { at, done, bad } = stageProgress(st);
  const parts = STEPS.map(([label, ic], i) => {
    const isDone = i < done;
    const isNow = !bad && i === at && at < 3;
    const isBad = bad && i === at;
    const cls = isBad ? "bad" : isDone ? "done" : isNow ? "now" : "";
    const glyph = isBad ? icon("triangle-alert") : isDone ? icon("check") : isNow ? icon("loader-circle", "spin") : "";
    const text = isBad ? "Stalled" : i === 0 && st.kind === "sending" ? "Sending" : label;
    const meta = i === 1 && (isNow || isBad) ? `<span class="t" data-elapsed></span>` : i === 2 && st.kind === "reply" ? `<span class="t">${st.elapsedS}s</span>` : i === 0 && st.row ? `<span class="t">row ${st.row}</span>` : "";
    return `<span class="step ${cls}"><span class="node">${glyph}</span>${text}${meta}</span>${i < 2 ? `<span class="rail ${i < done - 0 && i < done ? "done" : ""}"></span>` : ""}`;
  }).join("");
  host.innerHTML = parts + (st.kind === "stalled" ? `<span class="detail" title="${esc(st.lastRow)}">no reply in ${st.elapsedS}s · ${esc(st.lastRow)}</span>` : "");
  tickElapsed();
}
function tickElapsed() {
  const st = snap && snap.stage;
  const el = document.querySelector("[data-elapsed]");
  if (!el || !st) return;
  el.textContent = st.kind === "stalled" ? `${st.elapsedS}s` : `${Math.max(0, Math.floor((Date.now() - st.sentAt) / 1000))}s`;
}
setInterval(tickElapsed, 500);

/* ── plumbing ────────────────────────────────────────── */
async function post(path, body) {
  try {
    const res = await fetch(path, { method: "POST", headers: { "content-type": "application/json", "x-desk-token": TOKEN }, body: JSON.stringify(body) });
    return await res.json();
  } catch (e) {
    return { ok: false, error: "The desk server did not answer." };
  }
}

function render() {
  if (!snap) return;
  renderAgents();
  renderChrome();
  renderTranscript();
  renderStage();
  syncSend();
  followBottom();
}

let es;
function connect() {
  es = new EventSource(`/api/events?t=${encodeURIComponent(TOKEN)}`);
  es.onmessage = (ev) => { snap = JSON.parse(ev.data); render(); };
  es.onerror = () => {
    // the desk process itself went away; EventSource retries on its own
    snap = { ...(snap || { agents: [], msgs: [], active: null, busy: false, stage: null, working: null }), error: "desk server stopped", endpoint: "127.0.0.1" };
    render();
  };
}
connect();

/* keys */
$("filter").addEventListener("input", (e) => { filter = e.target.value; agentsKey = ""; if (snap) renderAgents(); });
$("filter").addEventListener("keydown", (e) => {
  if (e.key === "Escape") { e.target.value = ""; filter = ""; agentsKey = ""; e.target.blur(); if (snap) renderAgents(); }
  if (e.key === "Enter") {
    const first = document.querySelector(".agent");
    if (first) { openAgent(first.dataset.name); e.target.blur(); input.focus(); }
  }
});
addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); $("filter").focus(); $("filter").select(); }
  else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "l") { e.preventDefault(); input.focus(); }
  else if (e.metaKey && /^[1-9]$/.test(e.key) && snap) { const a = snap.agents[Number(e.key) - 1]; if (a) { e.preventDefault(); openAgent(a.name); } }
});
addEventListener("focus", () => { if (document.activeElement === document.body) input.focus(); });
