// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// F1 grounding: the trust boundary (sanitizeGroundReply) and the hash contract.
import { test, expect, vi } from "vitest";
import { sanitizeGroundReply, groundChunk, groundHash, type GroundItem } from "./ai/ground";
import { redactor } from "./ai/redact";

const items: GroundItem[] = [
  { sid: 1, code: "magnification", def: "", excerpt: "I zoomed in and counted the gridlines to cope" },
  { sid: 2, code: "frustration", def: "", excerpt: "honestly it made me want to give up" },
];
const red = redactor([]);

test("valid quotes pass; hallucinated and empty ones drop; an invented id grounds nothing", () => {
  const recs = sanitizeGroundReply(items, [
    { sid: 1, quotes: ["zoomed in", "not in the excerpt at all", "  "] },
    { sid: 99, quotes: ["zoomed in"] }, // invented id
  ], red);
  expect(recs[1].quotes).toEqual(["zoomed in"]);
  expect(recs[99]).toBeUndefined();
});

// An item the model did not mention is not an item with no evidence. Recording
// it as grounded-with-nothing retires the question permanently: it carries a
// current hash, so it never becomes eligible again, and the run reports it to
// the researcher as having no evidence for their own coding. Leaving it
// unrecorded costs a second look, which is the cheaper mistake by far.
test("an item the model never answered gets no record, so it stays eligible", () => {
  const recs = sanitizeGroundReply(items, [{ sid: 1, quotes: ["zoomed in"] }], red);
  expect(recs[1]).toBeDefined();
  expect(recs[2]).toBeUndefined();
});

// ...and an item the model DID answer with nothing is a real answer: it says
// no single span carries the code, and it should not be paid for twice.
test("an explicit empty answer is recorded, and is not the same as silence", () => {
  const recs = sanitizeGroundReply(items, [
    { sid: 1, quotes: ["zoomed in"] }, { sid: 2, quotes: [] },
  ], red);
  expect(recs[2]).toBeDefined();
  expect(recs[2].quotes).toEqual([]);
});

test("an item with no quotes field gets an empty record, not a crash", () => {
  const recs = sanitizeGroundReply([items[0]], [
    { sid: 1 } as unknown as { sid: number; quotes: string[] },
  ], red);
  expect(recs[1].quotes).toEqual([]);
});

// ...while an answer made only of words that are not in the excerpt says neither:
// recording it as "no evidence" retired the segment, and a re-ground wiped good quotes.
test("an answer whose every quote is unusable gets no record", () => {
  const recs = sanitizeGroundReply(items, [
    { sid: 1, quotes: ["I zoomed in a lot", "[REDACTED_9] gridlines"] }, { sid: 2, quotes: [] },
  ], red);
  expect(recs[1]).toBeUndefined();
  expect(recs[2].quotes).toEqual([]);
});

test("quotes cap at 3 and dedupe", () => {
  const recs = sanitizeGroundReply([items[0]], [
    { sid: 1, quotes: ["zoomed", "zoomed", "counted", "gridlines", "cope"] },
  ], red);
  expect(recs[1].quotes).toEqual(["zoomed", "counted", "gridlines"]);
});

test("quotes carrying a redaction placeholder are dropped", () => {
  const r = redactor(["Ann Lee"]);
  const it: GroundItem = { sid: 3, code: "c", def: "", excerpt: "Ann Lee said the map was tiny" };
  const recs = sanitizeGroundReply([it], [
    { sid: 3, quotes: ["[REDACTED_1] said", "the map was tiny"] },
  ], r);
  expect(recs[3].quotes).toEqual(["the map was tiny"]);
});

test("the hash binds code AND excerpt — either change invalidates", () => {
  const h = groundHash("magnification", "some excerpt");
  expect(groundHash("magnification", "some excerpt")).toBe(h);
  expect(groundHash("zooming", "some excerpt")).not.toBe(h);
  expect(groundHash("magnification", "some excerpt edited")).not.toBe(h);
});

test("an item answered twice keeps its quotes when the other answer is empty", () => {
  const some = { sid: 1, quotes: ["zoomed in"] }, none = { sid: 1, quotes: [] };
  for (const reply of [[some, none], [none, some]])
    expect(sanitizeGroundReply(items, reply, red)[1].quotes).toEqual(["zoomed in"]);
});

test("a run counts the excerpts the model never answered about, apart from the answers it could not use", async () => {
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({
    output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({ items: [
      { sid: 1, quotes: ["zoomed in"] }, { sid: 2, quotes: ["words not there"] }, { sid: 99, quotes: [] }] }) }] }],
    usage: { input_tokens: 1, output_tokens: 1 },
  })));
  const three = [...items, { sid: 3, code: "c", def: "", excerpt: "never mentioned in the reply" }];
  const r = await groundChunk({ key: "k", model: "gpt-5.6-luna", items: three, redaction: red });
  vi.unstubAllGlobals();
  // #2 was answered (unusably) and #99 is invented: only #3 went unanswered
  expect([Object.keys(r.recs), r.unusable, r.unanswered]).toEqual([["1"], 2, 1]);
});
