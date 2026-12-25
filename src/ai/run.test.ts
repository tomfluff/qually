// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// The receipt's words about a run's requests. A Stop used to close the gate in
// silence; the first receipt draft then said "the rest was not sent" while one
// request was still on the wire. These pin what each request is called.
import { describe, expect, it } from "vitest";
import { costUnknown, groupingRows, consolidateRows, wherePid, clock, planNow, progressLine, runReadout, requestStory, retryPlan, spanWords, yieldOf, emptyTally } from "./run";

const N: [string, string] = ["candidate coding", "candidate codings"];

describe("run receipts", () => {
  it("names request numbers the way a reader says them", () => {
    expect(spanWords([0])).toBe("1");
    expect(spanWords([0, 1])).toBe("1 and 2");
    expect(spanWords([1, 2, 3])).toBe("2–4");
    expect(spanWords([0, 2, 3, 4, 6])).toBe("1, 3–5 and 7");
  });

  it("tells a stop with a request in flight truthfully", () => {
    expect(requestStory(["done", "inflight", "never"], { kind: "stopped" }, 2, N)).toEqual([
      "Request 1 finished: 2 candidate codings, kept.",
      "Request 2 was already sent when you stopped. OpenAI may bill it. Its answer was ignored.",
      "Request 3 was not sent.",
    ]);
  });

  it("a stop before anything was sent says only that", () => {
    expect(requestStory(["never", "never"], { kind: "stopped" }, 0, N)).toEqual(["Requests 1 and 2 were not sent."]);
    expect(requestStory(["never"], { kind: "stopped" }, 0, N)).toEqual(["The request was not sent."]);
  });

  it("a failure names what it landed earlier", () => {
    expect(requestStory(["done", "inflight", "never"], { kind: "failed", at: 1, error: "x" }, 1, N)).toEqual([
      "Request 1 finished: 1 candidate coding, kept.",
      "Request 2 was sent before it failed. OpenAI may bill it.",
      "Request 3 was not sent.",
    ]);
  });

  it("tells the four kinds of nothing apart", () => {
    expect(yieldOf({ ...emptyTally(), landed: 1, unusable: 3 })).toBe("landed");
    expect(yieldOf(emptyTally())).toBe("nothing-found");
    expect(yieldOf({ ...emptyTally(), unusable: 3 })).toBe("all-unusable");
    expect(yieldOf({ ...emptyTally(), skipped: 2 })).toBe("all-decided");
    expect(yieldOf({ ...emptyTally(), skipped: 2, unusable: 1 })).toBe("mixed-nothing");
  });

  it("retries only what never completed, and only for the approved inputs", () => {
    expect(retryPlan(["done", "inflight", "never"], "a", "a")).toEqual([1, 2]);
    expect(retryPlan(["done", "inflight", "never"], "a", "b")).toBeNull();
    expect(retryPlan(["done", "done"], "a", "a")).toBeNull();
  });
  it("a frozen plan's Try again needs a fresh approval once a line in it is edited", () => {
    // Scan freezes its chunks at Send; the line the researcher then took a name
    // out of must not go out as it read at approval
    const L = (id: number, text: string) => ({ id, ts: "", speaker: "P", text });
    const sent = [[L(1, "Anna said the labels are tiny"), L(2, "I zoomed in")]];
    const fp = (now: ReturnType<typeof L>[]) => JSON.stringify(planNow(sent, now, (l) => l.id, (l) => [l.speaker, l.text]));
    const approved = fp(sent.flat());
    expect(retryPlan(["inflight"], approved, fp([L(1, "Anna said the labels are tiny"), L(2, "I zoomed in")]))).toEqual([0]);
    expect(retryPlan(["inflight"], approved, fp([L(1, "She said the labels are tiny"), L(2, "I zoomed in")]))).toBeNull();
    expect(retryPlan(["inflight"], approved, fp([L(2, "I zoomed in")]))).toBeNull(); // deleted
    // a hand-edited file with two lines under one id: an edit to either counts
    const twins = [L(1, "Anna said so"), L(1, "Anna again")];
    const fp2 = (now: ReturnType<typeof L>[]) => JSON.stringify(planNow([twins], now, (l) => l.id, (l) => l.text));
    expect(fp2([L(1, "She said so"), L(1, "Anna again")])).not.toBe(fp2(twins));
  });
  it("says where a run is, by request, and what it has landed", () => {
    const noun: [string, string] = ["candidate coding", "candidate codings"];
    expect(progressLine(["done", "inflight", "never"], 1, noun)).toBe("Request 2 of 3 sent. 1 candidate coding so far.");
    // a Try again resends 3 after 1 and 2 are done: it is still request 3
    expect(progressLine(["done", "done", "inflight"], 4, noun)).toBe("Request 3 of 3 sent. 4 candidate codings so far.");
    // N2: the line says the request has LEFT, when, and what the run is doing;
    // the transcript a request covers is named, not just its number
    const at = "2026-12-20T14:02:00";
    const t = clock(at);
    expect(progressLine(["inflight"], 0, noun, { doing: "Scanning", sentAt: at }))
      .toBe(`Scanning. Sent at ${t}, waiting for OpenAI.`);
    expect(progressLine(["done", "inflight", "never", "never", "never"], 3, noun,
      { doing: "Searching", sentAt: at, label: (i) => `P0${i + 1}` }))
      .toBe(`Searching. Request 2 of 5 (P02) sent at ${t}. 3 candidate codings so far.`);
  });
  it("never reads a stopped run as run, and says when one last finished", () => {
    const day = (iso: string) => iso.slice(0, 10);
    expect(runReadout([], day)).toBe("not run yet");
    expect(runReadout([{ at: "2026-12-10" }], day)).toBe("last run 2026-12-10");
    expect(runReadout([{ at: "2026-12-10" }, { at: "2026-12-18", outcome: "aborted", runId: "r2" }], day))
      .toBe("last run 2026-12-18 (stopped), last finished 2026-12-10");
    // request 1 done, request 2 failed: the run did not finish
    expect(runReadout([{ at: "2026-12-18T01", runId: "r" }, { at: "2026-12-18T02", outcome: "failed", runId: "r" }], day))
      .toBe("last run 2026-12-18 (failed)");
    // ...and its Try again completed it
    expect(runReadout([{ at: "2026-12-18T01", runId: "r" }, { at: "2026-12-18T02", outcome: "failed", runId: "r" },
      { at: "2026-12-18T03", runId: "r" }], day)).toBe("last run 2026-12-18");
  });
});

it("Group into themes and Sort into areas each count only their own runs", () => {
  const row = (task: string, runId?: string, pid = "(codebook)") => ({ task, pid, runId });
  const themes = row("group", "t"), areas = row("areas", "a"), named = row("areas", "n", "(name area: 3 codes)");
  const log = [themes, areas, named, row("merge")];
  expect(groupingRows(log, "group", [])).toEqual([themes]);
  expect(groupingRows(log, "areas", [])).toEqual([areas]);
  // an areas run from before they were logged apart, known by the areas it left
  const old = row("group", "old");
  expect(groupingRows([themes, old], "areas", [{ runId: "old" }])).toEqual([old]);
  expect(groupingRows([themes, old], "group", [{ runId: "old" }])).toEqual([themes]);
  // a hand-made area has no run id, and neither has a row from before run ids
  expect(groupingRows([row("group")], "areas", [{}])).toEqual([]);
});

it("costUnknown: only a request that left and never reported its cost", () => {
  expect(costUnknown(["done", "inflight"], { kind: "failed", at: 1, error: "x" })).toBe(true);
  expect(costUnknown(["inflight"], { kind: "stopped" })).toBe(true);
  expect(costUnknown(["inflight"], { kind: "stopped", billed: true })).toBe(false);
  expect(costUnknown(["done", "never"], { kind: "stopped" })).toBe(false); // nothing was on the way
  expect(costUnknown(["done"], { kind: "done" })).toBe(false);
  expect(costUnknown([], null)).toBe(false);
});

it("Consolidate's last run is not a Where does this belong from the map", () => {
  const row = (task: string, pid: string) => ({ task, pid });
  const whole = row("reconcile", "(codebook)"), island = row("reconcile", "(island: Access)"), chosen = row("reconcile", "(focus: 2 codes)");
  expect(consolidateRows([whole, row("reconcile", wherePid(2)), island, row("merge", "(codebook)"), chosen]))
    .toEqual([whole, island, chosen]);
  expect(consolidateRows([row("reconcile", wherePid(1))])).toEqual([]);
});
