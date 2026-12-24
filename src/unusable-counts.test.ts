// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// An answer the app had to throw away is not "the model found nothing": every
// codebook run reports how many it discarded, as Suggest and Find do.
import { afterEach, expect, test, vi } from "vitest";
import { redactor } from "./ai/redact";
import { dedupeCodes } from "./ai/dedupe";
import { clusterCodes } from "./ai/cluster";
import { findSimilarWithAi } from "./ai/similar";
import { reconcileCodes, reconcileFocus } from "./ai/reconcile";

const codes = ["a", "b", "c", "d"].map((name) => ({ name, def: "", excerpts: ["x"] }));
const base = { key: "k", model: "gpt-5.6-luna", redaction: redactor([]) };
const answer = (reply: object) => vi.stubGlobal("fetch", async () => new Response(JSON.stringify({
  output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify(reply) }] }],
  usage: { input_tokens: 1, output_tokens: 1 },
})));
afterEach(() => vi.unstubAllGlobals());

test("Find duplicates counts the pairs it could not use", async () => {
  answer({ proposals: [{ from: "a", into: "ghost" }, { from: "a", into: "b", tier: "overlap" }, { from: "b", into: "a" }] });
  const r = await dedupeCodes({ ...base, codes });
  expect([r.proposals.length, r.unusable]).toEqual([1, 2]);
});

test("Group and Sort into areas count the groups they could not use", async () => {
  answer({ groups: [{ name: "g", codes: ["a", "ghost"] }, { name: "h", codes: ["c", "d"] }] });
  const r = await clusterCodes({ ...base, codes });
  expect([r.groups.length, r.unusable]).toEqual([1, 1]);
});

test("Find similar counts the matches it could not use", async () => {
  answer({ matches: [{ code: "ghost", band: "very", why: "" }, { code: "b", band: "very", why: "" }] });
  const r = await findSimilarWithAi({ ...base, focus: codes[0], book: codes.slice(1) });
  expect([r.matches.length, r.unusable]).toEqual([1, 1]);
});

const mixed = {
  clusters: [{ survivor: "ghost", codes: ["ghost", "a"] }, { survivor: "a", codes: ["a", "b"] }],
  actions: [
    { code: "ghost", action: "rename", newName: "x" },
    { code: "c", action: "rename", newName: "D" }, // taken by another code
    { code: "a", action: "rename", newName: "aa" }, // clustered already: redundant, not unusable
    { code: "d", action: "remove" }, // not asked for: never offered, never counted
  ],
};
test("Consolidate counts what it could not use, and only of what was asked", async () => {
  answer(mixed);
  const all = await reconcileCodes({ ...base, codes });
  expect([all.plan.clusters.length, all.plan.actions.length, all.plan.unusable]).toEqual([1, 0, 3]);
  answer({ ...mixed, reviewedFocus: [] });
  const focus = await reconcileFocus({ ...base, focus: codes.slice(0, 1), context: codes.slice(1) });
  expect([focus.plan.clusters.length, focus.plan.actions.length, focus.plan.unusable]).toEqual([1, 0, 3]);
});
