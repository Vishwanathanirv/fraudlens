import { describe, expect, it } from "vitest";
import { actionFor, step, summary, typing } from "../src/engine/triage";

const el = (tagName: string, extra: Record<string, unknown> = {}) => ({ tagName, ...extra });

describe("keys", () => {
  it("maps the triage letters, in either case", () => {
    const m = { j: "next", K: "prev", a: "approve", R: "review", b: "block", u: "clear", c: "link", e: "file", "?": "help" } as const;
    for (const [key, want] of Object.entries(m)) expect(actionFor({ key }, el("BODY"), false)).toBe(want);
  });
  it("ignores every other key", () => {
    for (const key of ["x", "Enter", " ", "Tab", "1", "Escape", "ArrowLeft"]) expect(actionFor({ key }, el("BODY"), true)).toBeNull();
  });
  it("lets Ctrl, Cmd and Alt through to the browser", () => {
    for (const mod of ["ctrlKey", "metaKey", "altKey"]) {
      expect(actionFor({ key: "c", [mod]: true }, el("BODY"), false)).toBeNull();
      expect(actionFor({ key: "a", [mod]: true }, el("BODY"), false)).toBeNull(); // select all
      expect(actionFor({ key: "r", [mod]: true }, el("BODY"), false)).toBeNull(); // reload
    }
  });
  it("takes the arrows only while focus is in the list", () => {
    expect(actionFor({ key: "ArrowDown" }, el("TR"), true)).toBe("next");
    expect(actionFor({ key: "ArrowUp" }, el("TR"), true)).toBe("prev");
    expect(actionFor({ key: "ArrowDown" }, el("BODY"), false)).toBeNull();
  });
  it("does not repeat a mark when a key is held, but does keep moving", () => {
    expect(actionFor({ key: "b", repeat: true }, el("BODY"), false)).toBeNull();
    expect(actionFor({ key: "c", repeat: true }, el("BODY"), false)).toBeNull();
    expect(actionFor({ key: "j", repeat: true }, el("BODY"), false)).toBe("next");
  });
});

describe("typing", () => {
  it("keeps out of fields and anything editable", () => {
    for (const t of [el("INPUT"), el("input"), el("TEXTAREA"), el("SELECT"), el("DIV", { isContentEditable: true }), el("DIV", { getAttribute: (n: string) => (n === "contenteditable" ? "true" : null) }), el("SPAN", { closest: () => ({}) })]) {
      expect(typing(t)).toBe(true);
      expect(actionFor({ key: "b" }, t, false)).toBeNull();
    }
  });
  it("is not fooled by contenteditable=false or a plain element", () => {
    expect(typing(el("DIV", { getAttribute: (n: string) => (n === "contenteditable" ? "false" : null) }))).toBe(false);
    expect(typing(el("BUTTON"))).toBe(false);
    expect(typing(null)).toBe(false);
  });
});

describe("moving", () => {
  it("stays inside the list", () => {
    expect(step(0, 5, -1)).toBe(0);
    expect(step(4, 5, 1)).toBe(4);
    expect(step(2, 5, 1)).toBe(3);
    expect(step(0, 0, 1)).toBe(0);
  });
});

describe("what the marks say", () => {
  it("counts agreement, and the fraud among what was stopped and what was approved", () => {
    const s = summary([
      { model: "block", mark: "block", fraud: true },
      { model: "block", mark: "approve", fraud: true },
      { model: "review", mark: "review", fraud: false },
      { model: "approve", mark: undefined, fraud: true },
      { model: "review", mark: "block", fraud: false },
    ]);
    expect(s).toEqual({ n: 4, agree: 2, stopped: 3, stoppedFraud: 1, approvedFraud: 1 });
  });
  it("is all zero with nothing marked", () => {
    expect(summary([{ model: "block", mark: undefined, fraud: true }])).toEqual({ n: 0, agree: 0, stopped: 0, stoppedFraud: 0, approvedFraud: 0 });
  });
});
