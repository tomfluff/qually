// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// The receipt's reason for an unusable answer is worded for one answer
// ("it named…"); it has to agree with the count it follows.
import { expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RunReceipt } from "./components/RunReceipt";
import { emptyTally } from "./ai/run";
import type { RunState } from "./components/useAiRun";

const receipt = (landed: number, unusable: number) => renderToStaticMarkup(createElement(RunReceipt, {
  name: "Suggest codes", noun: ["candidate coding", "candidate codings"], where: "waiting", onClose: () => {},
  unusableWhy: "it named a line or a code that was not sent",
  state: { phase: "ended", runId: "r", statuses: ["done"], tally: { ...emptyTally(), landed, unusable },
    end: { kind: "done" }, fingerprint: "", at: "" } as RunState,
}));

it("says 'they named' after several unusable answers, and 'it named' after one", () => {
  expect(receipt(2, 3)).toContain("3 answers were discarded as unusable (they named a line or a code that was not sent)");
  expect(receipt(2, 1)).toContain("1 answer was discarded as unusable (it named a line or a code that was not sent)");
  expect(receipt(0, 3)).toContain("all 3 answers were unusable (they named");
  expect(receipt(0, 1)).toContain("its one answer was unusable (it named");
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
  expect(known).toContain("it was billed");
  expect(known).toContain("Cost: $0.0100 ");
  // stopped between requests: nothing was on the way
  expect(ended(["done", "never"], { kind: "stopped" })).toContain("Cost: $0.0100 ");
});
