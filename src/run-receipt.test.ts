// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// The receipt says how many answers were dropped and why, in agreement with
// the count, and what the cost leaves out.
import { expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RunReceipt } from "./components/RunReceipt";
import { emptyTally } from "./ai/run";
import type { RunState } from "./components/useAiRun";

const receipt = (landed: number, unusable: number) => renderToStaticMarkup(createElement(RunReceipt, {
  name: "Suggest codes", noun: ["candidate coding", "candidate codings"], where: "waiting", onClose: () => {},
  unusableWhy: "the line or code wasn't in what you sent",
  state: { phase: "ended", runId: "r", statuses: ["done"], tally: { ...emptyTally(), landed, unusable },
    end: { kind: "done" }, fingerprint: "", at: "" } as RunState,
}));

it("says how many answers were dropped, and why", () => {
  expect(receipt(2, 3)).toContain("3 dropped: the line or code wasn&#x27;t in what you sent.");
  expect(receipt(2, 1)).toContain("1 dropped: the line or code wasn&#x27;t in what you sent.");
  expect(receipt(0, 3)).toContain("All 3 answers were dropped: the line");
  expect(receipt(0, 1)).toContain("The answer was dropped: the line");
});

it("says the cost leaves out a request whose cost never came back, and only then", () => {
  const ended = (statuses: RunState["statuses"], end: RunState["end"]) => renderToStaticMarkup(createElement(RunReceipt, {
    name: "Suggest codes", noun: ["candidate coding", "candidate codings"], where: "waiting", onClose: () => {},
    state: { phase: "ended", runId: "r", statuses, tally: { ...emptyTally(), costUsd: 0.01 }, end, fingerprint: "", at: "" } as RunState,
  })).replace(/<[^>]+>/g, "");
  expect(ended(["done", "inflight"], { kind: "failed", at: 1, error: "x" }))
    .toContain("Cost so far: $0.0100, not counting the request that failed");
  expect(ended(["inflight"], { kind: "stopped" })).toContain("not counting the request that was stopped");
  // the answer could not be used, but OpenAI said what it cost
  const known = ended(["done", "inflight"], { kind: "failed", at: 1, error: "x", billed: true });
  expect(known).toContain("OpenAI billed it");
  expect(known).toContain("Cost: $0.0100.");
  // stopped between requests: nothing was on the way
  expect(ended(["done", "never"], { kind: "stopped" })).toContain("Cost: $0.0100.");
});

// Try again clears the failed request's state; its possible bill must not go with it
it("still says so after a Try again that went through: an earlier attempt may have been billed", () => {
  const ended = (statuses: RunState["statuses"], end: RunState["end"], uncosted?: number) => renderToStaticMarkup(createElement(RunReceipt, {
    name: "Suggest codes", noun: ["candidate coding", "candidate codings"], where: "waiting", onClose: () => {},
    state: { phase: "ended", runId: "r", statuses, tally: { ...emptyTally(), landed: 1, costUsd: 0.01 }, end, fingerprint: "", at: "", uncosted } as RunState,
  })).replace(/<[^>]+>/g, "");
  expect(ended(["done"], { kind: "done" }, 1))
    .toContain("Cost: $0.0100, not counting an earlier attempt that may have been billed. Details are in Export");
  expect(ended(["done"], { kind: "done" }, 2)).toContain("not counting 2 earlier attempts that may have been billed");
  // and a second failure names both
  expect(ended(["inflight"], { kind: "failed", at: 0, error: "x" }, 1))
    .toContain("Cost so far: $0.0100, not counting the request that failed, or an earlier attempt that may have been billed");
  expect(ended(["done"], { kind: "done" })).toContain("Cost: $0.0100. Details are in Export");
});
