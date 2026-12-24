// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// The Assist tab's review panels, from the 2026-12-25 review. Logic is run;
// what lives in a handler is read as text, the way ui-round3.test.ts reads it.
import { expect, test } from "vitest";
import { readFileSync } from "node:fs";

const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const code = (p: string) => src(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

// Handing on from the CARD matched no button by its label, so Reject landed on
// the next draft's Accept: a second Enter accepted a definition nobody read
test("rejecting a draft definition moves on to the next Reject, not to its Accept", () => {
  const view = code("./components/AssistView.tsx");
  expect(view).toMatch(/onClick=\{\(e\) => \{ next\(e\.currentTarget\); useStore\.getState\(\)\.rejectDefDraft\(code\); \}\}/);
  expect(view).toMatch(/refocusNeighbour\(from, "\.defDraft"/);
});

// Folding a set-aside code first brought it back into the codebook, as a step
// and a Decisions row of its own: "Undo that" left the code no longer set aside
test("folding a set-aside code is one step, and undoing it leaves the code set aside", () => {
  expect(code("./components/TailQueue.tsx")).toMatch(/if \(aside && what === "keep"\) st\.setParked\(code, false\);/);
  expect(code("./components/TailQueue.tsx")).not.toMatch(/what !== "park"\) st\.setParked/);
});
