import { describe, expect, test } from "bun:test";
import { activeAgentExpr, agentsExpr, openExpr, rowCenterExpr } from "../lib/dom";
import { ROW_NAMES } from "../commands/new";

// a page double that answers only the two exact roster selectors, so a list-only
// collector cannot see the pinned card (Grok Bot 1.9.0, 2026-12-09)
const PINNED = ".sand-pinned-grid__tiles [data-agent-id]";
const LIST = ".sand-agents-list__list [data-agent-id]";

function row(label: string, selected = false) {
  return {
    textContent: label.split(",")[0]!, clicked: false, scrolled: false,
    getAttribute(k: string) {
      return k === "aria-label" ? label : k === "aria-selected" ? String(selected) : k === "data-agent-id" ? label : null;
    },
    click() { this.clicked = true; },
    scrollIntoView() { this.scrolled = true; },
    getBoundingClientRect() { return { x: 10, y: 20, width: 40, height: 20 }; },
  };
}
type Row = ReturnType<typeof row>;

function page(pinned: Row[], listed: Row[], header = "Relic5") {
  const span = (textContent: string) => ({ textContent });
  const scope = { querySelectorAll: () => [span(header)], parentElement: null };
  const details = { getAttribute: (k: string) => (k === "aria-label" ? "View conversation details" : null), closest: () => scope };
  const document = {
    querySelectorAll(sel: string) {
      if (sel === PINNED) return pinned;
      if (sel === LIST) return listed;
      if (sel.includes(PINNED) && sel.includes(LIST)) return [...listed, ...pinned]; // a selector list gives document order
      if (sel === "button") return [...listed, ...pinned, details];
      return [span("stale")];
    },
  };
  return (expr: string): any => new Function("document", `return ${expr}`)(document);
}

describe("pinned agents", () => {
  test("agentsExpr lists the pinned card first, then the list rows", () => {
    const ev = page([row("Anya, Main Bot")], [row("Relic5, Unread"), row("test, Unread")]);
    expect(ev(agentsExpr)).toEqual([
      { name: "Anya", active: false }, { name: "Relic5", active: false }, { name: "test", active: false },
    ]);
  });

  test("rowCenterExpr finds a pinned card", () => {
    const a = row("Anya, Main Bot");
    expect(page([a], [])(rowCenterExpr("Anya"))).toEqual({ found: true, x: 30, y: 30 });
    expect(a.scrolled).toBe(true);
  });

  test("openExpr finds a pinned card", () => {
    const a = row("Anya, Main Bot");
    expect(page([a], [])(openExpr("Anya"))).toEqual({ clicked: true });
    expect(a.clicked).toBe(true);
  });

  test("a name seen twice is listed once, with the first row's flag", () => {
    const ev = page([row("Anya, Main Bot", true)], [row("Anya, Unread"), row("Relic5, Unread")]);
    expect(ev(agentsExpr)).toEqual([{ name: "Anya", active: true }, { name: "Relic5", active: false }]);
  });

  test("a pinned agent named Grok Bot is an agent, not the app title", () => {
    expect(page([row("Grok Bot, Main Bot")], [row("Relic5, Unread")], "Grok Bot")(activeAgentExpr)).toBe("Grok Bot");
  });

  test("new sees a pinned name, so it does not create a second one", () => {
    expect(page([row("Anya, Main Bot")], [row("Relic5, Unread")])(ROW_NAMES)).toEqual(["Anya", "Relic5"]);
  });
});
