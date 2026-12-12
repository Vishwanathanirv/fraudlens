import { describe, expect, it } from "vitest";
import { parseTable } from "../src/engine/csv";
import { buildDataset, detectOrder, guessMapping, timeOf } from "../src/engine/mapping";

const utc = (y: number, m: number, d: number, h = 0, mi = 0, s = 0) => Date.UTC(y, m - 1, d, h, mi, s) / 1000;

describe("slash dates", () => {
  it("reads Excel's CSV form, month first: 11/2/2026 9:14 is 2 November", () => {
    expect(timeOf("11/2/2026 9:14", "mdy")).toBe(utc(2026, 11, 2, 9, 14));
  });
  it("reads the same text day first as 11 February", () => {
    expect(timeOf("11/2/2026 9:14", "dmy")).toBe(utc(2026, 2, 11, 9, 14));
  });
  it("reads seconds, 12-hour clocks, two-digit years and other separators", () => {
    expect(timeOf("11/2/2026 9:14:05", "mdy")).toBe(utc(2026, 11, 2, 9, 14, 5));
    expect(timeOf("3/4/2026 2:05 PM", "dmy")).toBe(utc(2026, 4, 3, 14, 5));
    expect(timeOf("3/4/2026 12:30 AM", "dmy")).toBe(utc(2026, 4, 3, 0, 30));
    expect(timeOf("3/4/2026 12:30 PM", "dmy")).toBe(utc(2026, 4, 3, 12, 30));
    expect(timeOf("03-04-26", "dmy")).toBe(utc(2026, 4, 3));
    expect(timeOf("3.4.2026 18:00", "dmy")).toBe(utc(2026, 4, 3, 18));
  });
  it("refuses what is not a date rather than rolling it over", () => {
    expect(timeOf("31/2/2026", "dmy")).toBeNaN(); // there is no 31 February
    expect(timeOf("13/13/2026", "dmy")).toBeNaN();
    expect(timeOf("1/1/2026 25:00", "dmy")).toBeNaN();
    expect(timeOf("1/1/2026 13:00 PM", "dmy")).toBeNaN();
    expect(timeOf("hello")).toBeNaN();
  });
});

describe("times with no zone are taken as written, on any machine", () => {
  it("reads 2026-11-02 09:14:05 as 09:14 UTC, not as the viewer's local time", () => {
    expect(timeOf("2026-11-02 09:14:05")).toBe(utc(2026, 11, 2, 9, 14, 5));
    expect(timeOf("2026-11-02T09:14:05")).toBe(utc(2026, 11, 2, 9, 14, 5));
  });
  it("still honours a stated zone", () => {
    expect(timeOf("2026-11-02T09:14:05Z")).toBe(utc(2026, 11, 2, 9, 14, 5));
    expect(timeOf("2026-11-02T09:14:05+05:30")).toBe(utc(2026, 11, 2, 3, 44, 5));
    expect(timeOf("2026-11-02")).toBe(utc(2026, 11, 2));
  });
  it("keeps epoch seconds and milliseconds as they were", () => {
    expect(timeOf("1700000000")).toBe(1_700_000_000);
    expect(timeOf("1700000000000")).toBe(1_700_000_000);
  });
});

describe("working out the order from the column", () => {
  it("a first number above 12 can only be a day", () => {
    expect(detectOrder(["13/2/2026", "1/3/2026"])).toMatchObject({ order: "dmy", certain: true });
  });
  it("a second number above 12 can only be a day the other way", () => {
    expect(detectOrder(["2/13/2026", "1/3/2026"])).toMatchObject({ order: "mdy", certain: true });
  });
  it("guesses month first when nothing settles it, and says it guessed", () => {
    const r = detectOrder(["11/2/2026 9:14", "11/2/2026 9:20"]);
    expect(r).toMatchObject({ order: "mdy", certain: false, ambiguous: true, example: "11/2/2026 9:14" });
  });
  it("has nothing to say about ISO dates, or dates that read the same both ways", () => {
    expect(detectOrder(["2026-11-02", "2026-11-03"])).toMatchObject({ ambiguous: false });
    expect(detectOrder(["5/5/2026", "6/6/2026"])).toMatchObject({ ambiguous: false });
  });
});

describe("a file as Excel writes it to CSV", () => {
  const csv = "id,time,amount,score,fraud\na1,11/2/2026 9:14,1250,0.05,0\na2,11/2/2026 9:20,899.5,0.12,0\na3,11/2/2026 10:02,15400,0.91,1\na4,11/2/2026 11:45,320,0.08,0\na5,11/2/2026 12:30,7800.25,0.77,1\na6,11/2/2026 14:05,450,0.03,0\n";
  const t = parseTable(csv);
  it("opens, with six payments on 2 November, and says the order was a guess", () => {
    const r = buildDataset(t, guessMapping(t.header), "book1.csv", "INR");
    expect(r.dataset.t).toHaveLength(6);
    expect(r.skipped).toBe(0);
    expect(r.dataset.timeKind).toBe("epoch");
    expect(r.dataset.t[0]).toBe(utc(2026, 11, 2, 9, 14));
    expect(r.dataset.t[5]).toBe(utc(2026, 11, 2, 14, 5));
    expect(r.notes.join(" ")).toContain("11/2/2026 9:14 could be 2 Nov 2026 or 11 Feb 2026; they were read month first");
  });
  it("opens day first when asked, and then does not warn", () => {
    const r = buildDataset(t, guessMapping(t.header), "book1.csv", "INR", { dateOrder: "dmy" });
    expect(r.dataset.t[0]).toBe(utc(2026, 2, 11, 9, 14));
    expect(r.notes.join(" ")).not.toContain("could be");
  });
  it("does not warn when the column settles it", () => {
    const t2 = parseTable(csv.replace("11/2/2026 9:14", "13/2/2026 9:14"));
    const r = buildDataset(t2, guessMapping(t2.header), "x.csv", "INR");
    // 13/2 can only be 13 February, which settles the column day first: the other rows are 11 February, and the file is sorted by time
    expect(r.dataset.t[0]).toBe(utc(2026, 2, 11, 9, 20));
    expect(r.dataset.t[5]).toBe(utc(2026, 2, 13, 9, 14));
    expect(r.notes.join(" ")).not.toContain("could be");
  });
});

describe("a file with no risk score", () => {
  it("says what the score is and why it is needed, instead of only naming the column", () => {
    const t = parseTable("time,amount,fraud\n11/2/2026 9:14,1250,0\n11/2/2026 9:20,899.5,1");
    expect(() => buildDataset(t, guessMapping(t.header), "plain.csv", "INR")).toThrow(/Choose a column for: Score\. FraudLens prices decisions on your model's risk score/);
  });
});
