import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import { Cdp } from "../lib/cdp";
import { run } from "../commands/avatar";

// avatar reads and resets the photo through list rows only, so a pinned-only agent
// must be refused before any click (pinned avatars are not supported yet)
const PINNED = ".sand-pinned-grid__tiles [data-agent-id]";
const LIST = ".sand-agents-list__list [data-agent-id]";

const anya = {
  textContent: "Anya",
  getAttribute: (k: string) => (k === "aria-label" ? "Anya, Main Bot" : k === "data-agent-id" ? "a1" : null),
  querySelector: (s: string) => (s === "img" ? { src: "sand-avatar://photo/existing.png" } : null),
  scrollIntoView() {},
  getBoundingClientRect: () => ({ x: 10, y: 20, width: 40, height: 20 }),
};
const document = { querySelectorAll: (sel: string) => (sel === PINNED ? [anya] : sel === LIST ? [] : []) };

const actions: string[] = [];
const fake = {
  ev: async (expr: string) => new Function("document", `return ${expr}`)(document),
  clickAt: async (x: number, y: number) => { actions.push(`click ${x},${y}`); throw new Error("clicked"); },
  rightClickAt: async () => { actions.push("rightClick"); throw new Error("clicked"); },
  press: async (k: string) => { actions.push(`press ${k}`); },
  dropFiles: async () => { actions.push("drop"); throw new Error("dropped"); },
  close: () => {},
};
const spy = spyOn(Cdp, "connect").mockResolvedValue(fake as unknown as Cdp);
afterEach(() => { actions.length = 0; });
afterAll(() => spy.mockRestore());

test("avatar refuses a pinned-only agent before any click", async () => {
  const logs: string[] = [];
  await expect(run((s) => logs.push(s), ["avatar", "Anya", "--shape", "heart"])).rejects.toThrow('no bot named "Anya"');
  expect(actions).toEqual([]);
  expect(logs).toEqual([]);
  expect(spy).toHaveBeenCalled();
});
