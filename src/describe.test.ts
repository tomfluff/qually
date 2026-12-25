// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Describe codes: the trust boundary (sanitizeDescribeReply).
import { test, expect, vi } from "vitest";
import { sanitizeDescribeReply, describeCodes, type DescCodeInput, type DescDraft } from "./ai/describe";
import { redactor } from "./ai/redact";

const codes: DescCodeInput[] = [
  { name: "frustration", def: "", excerpts: [] },
  { name: "magnification", def: "old def", excerpts: [] },
];

test("keeps drafts for known codes, drops invented names and empty definitions", () => {
  const out = sanitizeDescribeReply(codes, [
    { code: "frustration", definition: "Marks moments of visible irritation." },
    { code: "nope", definition: "invented code" },
    { code: "magnification", definition: "   " },
  ]);
  expect(out).toEqual([{ code: "frustration", definition: "Marks moments of visible irritation." }]);
});

test("one draft per code — first wins", () => {
  const out = sanitizeDescribeReply(codes, [
    { code: "frustration", definition: "first" },
    { code: "frustration", definition: "second" },
  ]);
  expect(out).toEqual([{ code: "frustration", definition: "first" }]);
});

test("malformed drafts: missing fields drop instead of throwing", () => {
  const out = sanitizeDescribeReply(codes, [
    { definition: "no code" } as unknown as DescDraft,
    { code: "magnification" } as unknown as DescDraft,
    { code: "magnification", definition: " trimmed " },
  ]);
  expect(out).toEqual([{ code: "magnification", definition: "trimmed" }]);
});

// the neighbour of Ground's unanswered excerpts: 16 codes sent, one draft back,
// and the receipt spoke of the one
test("a run counts the codes the model sent no draft for, apart from the drafts it could not use", async () => {
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({
    output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({ descriptions: [
      { code: "frustration", definition: "Marks irritation." }, { code: "magnification", definition: " " }, { code: "nope", definition: "x" }] }) }] }],
    usage: { input_tokens: 1, output_tokens: 1 },
  })));
  const three = [...codes, { name: "never mentioned", def: "", excerpts: [] }];
  const r = await describeCodes({ key: "k", model: "gpt-5.6-luna", codes: three, redaction: redactor([]) });
  vi.unstubAllGlobals();
  // "magnification" was answered (unusably) and "nope" is invented: one code went unanswered
  expect([r.drafts.length, r.unusable, r.unanswered]).toEqual([1, 2, 1]);
});
