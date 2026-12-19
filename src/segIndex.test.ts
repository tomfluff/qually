// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
import { describe, expect, it } from "vitest";
import { byPid, firstCover, linesIn, park, parkOnLeave, unpark, type Parked } from "./segIndex";
import { projectGeneration, projectSwapped } from "./sessionReset";

describe("linesIn", () => {
  // ids skip (withheld speech), so the slice is by id, not by position
  const lines = [1, 2, 4, 7, 8, 12].map((id) => ({ id }));
  const ids = (s: number, e: number) => linesIn(lines, s, e).map((l) => l.id);

  it("is the same as filtering the whole transcript", () => {
    for (let s = 0; s <= 13; s++) for (let e = s; e <= 13; e++) {
      expect(ids(s, e)).toEqual(lines.filter((l) => l.id >= s && l.id <= e).map((l) => l.id));
    }
  });
  it("handles a range between ids, past the end, and an empty transcript", () => {
    expect(ids(5, 6)).toEqual([]);
    expect(ids(13, 20)).toEqual([]);
    expect(linesIn([], 1, 5)).toEqual([]);
  });
});

describe("byPid", () => {
  const segs = [
    { pid: "P1", n: 1, ok: true }, { pid: "P2", n: 2, ok: true },
    { pid: "P1", n: 3, ok: false }, { pid: "P1", n: 4, ok: true },
  ];
  it("keeps input order within a transcript, so find() picks the same segment", () => {
    const m = byPid(segs, (s) => s.ok);
    expect(m.get("P1")!.map((s) => s.n)).toEqual([1, 4]);
    expect(m.get("P2")!.map((s) => s.n)).toEqual([2]);
    expect(m.get("P3")).toBeUndefined();
    expect(byPid(segs).get("P1")!.map((s) => s.n)).toEqual([1, 3, 4]);
  });
});

describe("firstCover", () => {
  it("answers what find() over the transcript's segments did, overlaps included", () => {
    let seed = 7;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    for (let round = 0; round < 50; round++) {
      const segs = Array.from({ length: rnd(30) }, (_, n) => {
        const start = 1 + rnd(40);
        return { n, start, end: start + rnd(12) };
      });
      const ids = Array.from({ length: 61 }, (_, i) => i);
      const cover = firstCover(segs, ids);
      for (const id of ids) {
        expect(cover(id)).toBe(segs.find((s) => s.start <= id && id <= s.end));
      }
    }
  });
  it("is empty for no segments", () => expect(firstCover([], [1, 2, 3])(3)).toBeUndefined());
  it("walks real lines: timestamp ids and fractional ids", () => {
    // ms timestamps: 300 spans of 11 s each would be 3.3M integers to claim
    const ids = Array.from({ length: 600 }, (_, i) => i * 6000);
    const segs = Array.from({ length: 300 }, (_, i) => ({ start: i * 12000, end: i * 12000 + 11000 }));
    const t0 = performance.now();
    const cover = firstCover(segs, ids);
    expect(performance.now() - t0).toBeLessThan(200);
    for (const id of ids) expect(cover(id)).toBe(segs.find((s) => s.start <= id && id <= s.end));
    expect(firstCover([{ start: 1, end: 3 }], [1, 1.5, 3])(1.5)).toEqual({ start: 1, end: 3 });
  });
});

describe("park / unpark", () => {
  // a list of 50px rows, scrolled into the middle of one
  const fake = (scrollOffset: number) => {
    const calls: [number, number | undefined][] = [];
    return {
      calls,
      scrollOffset,
      findItemIndex: (o: number) => Math.floor(o / 50),
      getItemOffset: (i: number) => i * 50,
      scrollToIndex: (i: number, o?: { offset?: number }) => { calls.push([i, o?.offset]); },
    };
  };
  const rows = (...keys: string[]) => keys.map((key) => ({ key }));

  it("comes back to the same row and depth when rows above it came or went", () => {
    const at = park(fake(130), rows("a", "b", "c", "d"))!;
    expect(at).toEqual({ key: "c", index: 2, offset: 30 });
    const v = fake(0);
    unpark(v, rows("x", "y", "a", "b", "c", "d"), at);
    expect(v.calls).toEqual([[4, 30]]);
  });
  it("falls back to the row in its place, from its top, when that row is gone", () => {
    const at: Parked = { key: "c", index: 2, offset: 30 };
    const v = fake(0);
    unpark(v, rows("a", "b", "d"), at);
    unpark(v, rows("a"), at);
    expect(v.calls).toEqual([[2, undefined], [0, undefined]]);
  });
  it("parks on the way out, but never carries a row across a project switch", () => {
    let at: Parked | null = null;
    parkOnLeave(fake(130), rows("a", "b", "c", "d"), (p) => { at = p; }, projectGeneration())();
    expect(at).toEqual({ key: "c", index: 2, offset: 30 });
    // a list mounted in the last project: the switch clears its spot, the old
    // cleanup runs, then one set up for the next project's rows at the old
    // offset — neither parks
    const born = projectGeneration();
    const leave = parkOnLeave(fake(130), rows("a", "b", "c", "d"), (p) => { at = p; }, born);
    at = null;
    projectSwapped();
    leave();
    parkOnLeave(fake(130), rows("x", "y", "z", "w"), (p) => { at = p; }, born)();
    expect(at).toBeNull();
  });
  it("does nothing without a list, a place or rows", () => {
    expect(park(null, rows("a"))).toBeNull();
    expect(park(fake(0), [])).toBeNull();
    const v = fake(0);
    unpark(v, rows("a"), null);
    unpark(v, [], { key: "a", index: 0, offset: 0 });
    expect(v.calls).toEqual([]);
  });
});
