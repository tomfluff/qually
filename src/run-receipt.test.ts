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
