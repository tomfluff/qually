// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// The thin tail queue: what it puts in front of you, and what it stops asking.
import { describe, it, expect } from "vitest";
import { tailQueue, tailSequence, triaged, lastVerdicts, cardAt } from "./components/TailQueue";
import type { Decision } from "./state/store";

const cb = (...names: string[]) =>
  Object.fromEntries(names.map((n) => [n, { def: "" }])) as Record<string, { def: string; parked?: boolean }>;
const stats = (m: Record<string, number>) =>
  Object.fromEntries(Object.entries(m).map(([c, segs]) => [c, { segs, pids: 1 }]));
const d = (kind: Decision["kind"], codes: string[], extra: Partial<Decision> = {}): Decision =>
  ({ at: "", kind, codes, why: "", source: "you", ...extra });

describe("what the tail queue holds", () => {
  const book = cb("stray", "thin", "solid");
  const counts = stats({ stray: 1, thin: 2, solid: 9 });

  it("holds only the codes at or under the size you asked for", () => {
    expect(tailQueue(book, counts, [], 1)).toEqual(["stray"]);
    expect(tailQueue(book, counts, [], 2)).toEqual(["stray", "thin"]);
  });

  it("puts the thinnest first", () => {
    expect(tailQueue(cb("a", "b"), stats({ a: 2, b: 1 }), [], 2)).toEqual(["b", "a"]);
  });

  it("counts a code with no excerpts at all as thin", () => {
    expect(tailQueue(cb("empty"), {}, [], 1)).toEqual(["empty"]);
  });

  it("leaves out codes you have set aside", () => {
    const parked = { ...book, stray: { def: "", parked: true } };
    expect(tailQueue(parked, counts, [], 1)).toEqual([]);
  });

  it("stops asking once you have decided", () => {
    for (const kind of ["keep", "park", "remove"] as const) {
      expect(tailQueue(book, counts, [d(kind, ["stray"])], 1)).toEqual([]);
    }
    // …but a merge marks nobody: the survivor now holds excerpts nobody read
    expect(tailQueue(book, counts, [d("merge", ["stray", "gone"])], 1)).toEqual(["stray"]);
  });

  it("asks about a name recoded after a delete — a name is not an identity", () => {
    // the ledger row is about a code that no longer exists; a live code with
    // the same name is a NEW code that has not been read. A WITHDRAWN code is
    // different: it is still in the book, and it was just decided about.
    expect(tailQueue(book, counts, [d("delete", ["stray"])], 1)).toEqual(["stray"]);
    expect(tailQueue(book, counts, [d("remove", ["stray"])], 1)).toEqual([]);
    // same for a name that was folded away and later typed again
    expect(tailQueue(book, counts, [d("merge", ["solid", "stray"])], 1)).toEqual(["stray"]);
  });

  it("asks again if the decision was undone", () => {
    expect(tailQueue(book, counts, [d("keep", ["stray"], { undone: true })], 1)).toEqual(["stray"]);
  });

  it("treats a merge as read by nobody", () => {
    // the folded-away name is out of the book; the survivor holds evidence
    // that has just changed under it and gets asked about if it is still thin
    expect(triaged([d("merge", ["solid", "stray"])])).toEqual(new Set());
  });

  it("reopens the survivor's earlier verdict when a merge changes its evidence", () => {
    // ONE merge policy: a keep noted before the merge was about a code whose
    // excerpts have since changed — both derived views must agree it is open
    const after = [d("keep", ["stray"]), d("merge", ["stray", "gone"])];
    expect(triaged(after).has("stray")).toBe(false);
    expect(lastVerdicts(after).has("stray")).toBe(false);
    expect(tailQueue(book, counts, after, 1)).toEqual(["stray"]);
  });

  it("does not treat a turned-down proposal as a verdict on its codes", () => {
    // dismissing a merge says nothing about whether those codes are thin
    expect(tailQueue(book, counts, [d("dismiss", ["stray", "thin"])], 1)).toEqual(["stray"]);
  });
});

describe("walking back through verdicts", () => {
  const book = cb("stray", "thin");
  const counts = stats({ stray: 1, thin: 1 });

  it("bringing a code back opens its card again", () => {
    const after = [d("park", ["stray"]), d("unpark", ["stray"])];
    expect(triaged(after).has("stray")).toBe(false);
    expect(tailQueue(book, counts, after, 1)).toEqual(["stray", "thin"]);
  });

  it("reports the verdict a card currently carries, and only the last one", () => {
    const v = lastVerdicts([d("keep", ["stray"]), d("park", ["stray"])]);
    expect(v.get("stray")?.kind).toBe("park");
    expect(v.get("stray")?.at).toBe(1);
  });

  it("forgets a verdict that was taken back", () => {
    expect(lastVerdicts([d("keep", ["stray"], { undone: true })]).has("stray")).toBe(false);
  });

  it("a verdict follows its code through a rename, and ends with a delete", () => {
    // asked again about a code you already kept, because you fixed its name
    const renamed = [d("keep", ["old"]), d("rename", ["stray", "old"])];
    expect(tailQueue(book, counts, renamed, 1)).toEqual(["thin"]);
    expect(lastVerdicts(renamed).get("stray")).toEqual({ kind: "keep", at: 0 });
    // Settings' case sweep renames with no ledger row at all
    expect(tailQueue(cb("Stray", "Thin"), stats({ Stray: 1, Thin: 1 }), [d("keep", ["stray"])], 1)).toEqual(["Thin"]);
    // and a code typed later under a deleted one's name has not been read
    expect(tailQueue(book, counts, [d("keep", ["stray"]), d("delete", ["stray"])], 1)).toEqual(["stray", "thin"]);
  });

  it("keeps every thin code in the sequence, decided or not, so you can walk back", () => {
    expect(tailSequence(book, counts, 1)).toEqual(["stray", "thin"]);
    // …including one set aside: changing your mind about it has to be reachable
    expect(tailSequence({ ...book, stray: { def: "", parked: true } }, counts, 1))
      .toEqual(["stray", "thin"]);
  });
});

describe("the parked scope", () => {
it("the parked scope is the whole shelf, however thick the codes on it", () => {
  const book = {
    stray: { def: "" },
    shelved: { def: "", parked: true },
    fatShelved: { def: "", parked: true },
    thick: { def: "" },
  };
  const counts = stats({ stray: 1, shelved: 1, fatShelved: 9, thick: 9 });
  // "all" is unchanged: thin parked codes stay in, so a verdict can be walked back
  expect(tailSequence(book, counts, 1)).toEqual(["shelved", "stray"]);
  // "parked" ignores the size limit entirely: a code was set aside by a
  // decision, not by its size, and the shelf must show all of it
  expect(tailSequence(book, counts, 1, "parked")).toEqual(["shelved", "fatShelved"]);
  // a live code never appears in the shelf however thin it is
  expect(tailSequence(book, counts, 3, "parked")).not.toContain("stray");
});
});

describe("where the queue's cursor lands", () => {
  const open = () => false;

  it("lands on the next unread card after a fold takes the current one away", () => {
    // reading a, folding it into z: the queue moves on to b, which the old
    // sequence had at index 1 and the rebuilt one (a gone) has at index 0
    const before = tailSequence(cb("a", "b", "c", "z"), stats({ a: 1, b: 1, c: 1, z: 9 }), 1);
    expect(before).toEqual(["a", "b", "c"]);
    const next = before[1];
    const after = tailSequence(cb("b", "c", "z"), stats({ b: 1, c: 1, z: 10 }), 1);
    expect(after[cardAt(after, next, open)]).toBe("b");
  });

  it("follows the work when nothing, or a code that left, is the cursor", () => {
    const seq = ["a", "b", "c"];
    const decided = (c: string) => c === "a";
    expect(cardAt(seq, null, decided)).toBe(1);
    expect(cardAt(seq, "gone", decided)).toBe(1);
    expect(cardAt(seq, "c", decided)).toBe(2);
    expect(cardAt([], null, open)).toBe(0);
  });
});

// Set aside, then Keep (which brings it back), then Ctrl+Z: the code is set aside
// again, and the card went on saying "You kept this one".
it("a Keep whose bringing back was undone no longer stands: the code is set aside", () => {
  const rows = (undone: boolean) => [d("park", ["stray"]), d("unpark", ["stray"], { undone }), d("keep", ["stray"])];
  expect(lastVerdicts(rows(true)).get("stray")?.kind).toBe("park");
  expect(lastVerdicts(rows(false)).get("stray")?.kind).toBe("keep"); // and Redo
  // another code's undone row says nothing about this one
  expect(lastVerdicts([d("unpark", ["other"], { undone: true }), d("keep", ["stray"])]).get("stray")?.kind).toBe("keep");
});
