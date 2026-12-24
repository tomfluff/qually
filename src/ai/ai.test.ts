// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// The parts of the AI path that must not be wrong: redaction (data leaves the
// device), the content hash (stale flags), and the guard against a hallucinated
// quote being rendered over text that doesn't exist.
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { redactor, splitTerms } from "./redact";
import { termsInPlain } from "./travels";
import { hashLine, renderChunk, chunksOf, scanChunk, buildSystem, LENSES } from "./flag";
import { MODELS, DEFAULT_MODEL, modelOf, costOf, worthCaching, MIN_CACHEABLE_TOKENS } from "./openai";
import type { Line } from "../state/store";
import { sanitizeSuggestReply, renderCodebook, renderWindow, renderSuggestChunk } from "./suggest";

const L = (id: number, text: string, speaker = "P"): Line => ({ id, ts: "", speaker, text });

// a Responses-API envelope: a reasoning item comes BEFORE the message item
const apiReply = (flags: unknown[]) => new Response(JSON.stringify({
  output: [
    { type: "reasoning", id: "rs_1", summary: [] },
    { type: "message", role: "assistant", content: [{ type: "output_text", text: JSON.stringify({ flags }) }] },
  ],
  usage: { input_tokens: 100, output_tokens: 20 },
}), { status: 200 });

describe("redaction", () => {
  const r = redactor(["Ann Lee", "Ann", "Acme Corp"]);

  it("replaces terms and restores them", () => {
    const red = r.redact("Ann Lee showed me the Acme Corp dashboard.");
    expect(red).toBe("[REDACTED_1] showed me the [REDACTED_3] dashboard.");
    expect(r.restore(red)).toBe("Ann Lee showed me the Acme Corp dashboard.");
  });

  it("prefers the longest term, so a name isn't half-redacted", () => {
    expect(r.redact("Ann Lee")).toBe("[REDACTED_1]");   // not "[REDACTED_2] Lee"
  });

  it("is case-insensitive but whole-word", () => {
    expect(r.redact("ANN said so")).toBe("[REDACTED_2] said so");
    expect(r.redact("Annapurna is a mountain")).toBe("Annapurna is a mountain"); // no partial hit
  });

  it("counts what it would remove", () => {
    expect(r.count("Ann and Ann Lee at Acme Corp")).toBe(3);
  });

  it("is a no-op with no terms — and must not crash on an empty list", () => {
    const none = redactor([]);
    expect(none.redact("Ann Lee")).toBe("Ann Lee");
    expect(none.count("Ann Lee")).toBe(0);
  });

  // JS \b is ASCII-only: these names used to pass through UNREDACTED (PII leak)
  // Settings split what was typed on commas only, so a list typed one per line
  // became a single term that matched nothing, and every name went out
  it("reads a list however it was typed or pasted", () => {
    const said = "Ann Lee met Bo at Acme.";
    const hidden = "[REDACTED_1] met [REDACTED_2] at [REDACTED_3].";
    for (const typed of ["Ann Lee, Bo, Acme", "Ann Lee\nBo\nAcme", "Ann Lee\r\nBo\r\nAcme\r\n",
      "Ann Lee; Bo; Acme", "Ann Lee\tBo\tAcme", "  Ann Lee  ,\n\n , Bo ;\n;Acme  "]) {
      expect(redactor(splitTerms([typed])).redact(said)).toBe(hidden);
      expect(redactor([typed]).redact(said)).toBe(hidden); // a list saved before the fix
    }
    expect(redactor(["田中、佐藤\nマイケル・スミス"]).redact("田中さんと佐藤さんとマイケル・スミスさん"))
      .toBe("[REDACTED_1]さんと[REDACTED_2]さんと[REDACTED_3]さん");
    expect(splitTerms([" ,\n;、 "])).toEqual([]);
    expect(termsInPlain([{ what: "code name", plural: "code names", values: ["asked Bo"] }], ["Ann Lee\nBo"])).toHaveLength(1);
  });

  it("the Settings field reads its list the same way", () => {
    const ui = readFileSync(new URL("../components/SettingsButton.tsx", import.meta.url), "utf8");
    expect(ui).toMatch(/redactTerms: splitTerms\(\[v\]\)/);
  });

  it("redacts names that start or end in non-ASCII letters", () => {
    const u = redactor(["José", "Łukasz", "田中"]);
    expect(u.redact("José said so.")).toBe("[REDACTED_1] said so.");
    expect(u.redact("and Łukasz agreed")).toBe("and [REDACTED_2] agreed");
    expect(u.redact("田中さんの意見")).toBe("[REDACTED_3]さんの意見"); // no spaces in CJK: bare match
    expect(u.redact("Josée is someone else")).toBe("Josée is someone else"); // still whole-word
    expect(u.count("José and 田中")).toBe(2);
  });

  // A word edge is where a reader sees one. Japanese writes a Latin name with no
  // space after it, and a file name joins its parts with "_"
  it("redacts a Latin name that touches Japanese, and one joined by an underscore", () => {
    const u = redactor(["Ken", "Maya"]);
    expect(u.redact("Kenさんが使った。次はKenの番")).toBe("[REDACTED_1]さんが使った。次は[REDACTED_1]の番");
    expect(u.redact("昨日Kenーと言った")).toBe("昨日[REDACTED_1]ーと言った");
    expect(u.redact("P01_Maya:12-14")).toBe("P01_[REDACTED_2]:12-14");
    expect(u.count("Kenさん, Maya_interview")).toBe(2);
    expect(u.redact("Kenya and Mayan")).toBe("Kenya and Mayan"); // still whole-word
  });

  it("redacts a Thai name inside running text, where words are not spaced", () => {
    expect(redactor(["สมชาย"]).redact("คุณสมชายบอกว่า")).toBe("คุณ[REDACTED_1]บอกว่า");
  });

  // the same name in another encoding looks identical, so nobody would think to
  // list it twice: macOS file names decompose accents, Word curls apostrophes,
  // Japanese puts a full-width space between family and given name
  it("redacts a listed name however its accents, apostrophe or space were typed", () => {
    const u = redactor(["José", "O'Brien", "田中 太郎", "がく"]);
    expect(u.redact("José".normalize("NFD") + " said")).toBe("[REDACTED_1] said");
    expect(redactor(["José".normalize("NFD")]).redact("JOSÉ said")).toBe("[REDACTED_1] said");
    expect(u.redact("then O\u2019Brien left")).toBe("then [REDACTED_2] left");
    expect(u.redact("田中\u3000太郎さん")).toBe("[REDACTED_3]さん");
    expect(u.redact("がく".normalize("NFD"))).toBe("[REDACTED_4]");
    expect(redactor(["Weiss"]).redact("Herr Weiſs")).not.toContain("Wei");
    expect(u.count("José".normalize("NFD") + " and O\u2019Brien")).toBe(2);
  });

  it("redacts a listed name in full-width letters, with or without the space in a Japanese or Korean name, and with other hyphens and apostrophes", () => {
    const u = redactor(["Ken", "田中 太郎", "佐藤花子", "이 수진", "Anne-Marie", "O'Brien", "Nguyễn"]);
    expect(u.redact("Ｋｅｎさん")).toBe("[REDACTED_1]さん");
    expect(redactor(["Ｋｅｎ"]).redact("Ken said")).toBe("[REDACTED_1] said");
    expect(u.redact("田中太郎さんと佐藤 花子さん")).toBe("[REDACTED_2]さんと[REDACTED_3]さん");
    expect(u.redact("이수진 씨")).toBe("[REDACTED_4] 씨");
    expect(u.redact("Anne\u2011Marie met O\u2018Brien")).toBe("[REDACTED_5] met [REDACTED_6]");
    expect(u.redact("Nguy\u00ea\u0303n left")).toBe("[REDACTED_7] left"); // a Vietnamese keyboard's own mix
    expect(u.redact("MarlowCross")).toBe("MarlowCross");
    expect(redactor(["Marlow Cross"]).redact("MarlowCross")).toBe("MarlowCross"); // spaced scripts keep their space
  });

  it("redacts a listed name in half-width katakana, with a hidden character inside, and with another dash, apostrophe or dot", () => {
    const u = redactor(["ケン", "マイケル・スミス", "O'Brien", "Anne-Marie", "Maya", "ガルシア"]);
    expect(u.redact("ｹﾝさんとｶﾞﾙｼｱさん")).toBe("[REDACTED_1]さんと[REDACTED_6]さん");
    expect(redactor(["ｹﾝ"]).redact("ケンさん")).toBe("[REDACTED_1]さん");
    expect(u.redact("マイケル･スミスとマイケル スミスとマイケルスミス")).toBe("[REDACTED_2]と[REDACTED_2]と[REDACTED_2]");
    expect(u.redact("O`Brien, O\u00b4Brien, O\u2032Brien")).toBe("[REDACTED_3], [REDACTED_3], [REDACTED_3]");
    expect(u.redact("Anne\u2013Marie and Anne Marie")).toBe("[REDACTED_4] and [REDACTED_4]");
    expect(u.redact("Ma\u00adya and M\u200baya")).toBe("[REDACTED_5] and [REDACTED_5]"); // soft hyphen, zero-width space
    expect(u.count("Ma\u00adya")).toBe(1);
    expect(u.restore(u.redact("Ma\u00adya said"))).toBe("Maya said");
    // not looser than that: other words keep their letters
    expect(u.redact("Mayan, Anne and Marie, OBrien")).toBe("Mayan, Anne and Marie, OBrien");
  });

  it("takes the longer name first whichever way each was typed", () => {
    expect(redactor(["Nguyễn".normalize("NFD"), "Nguyễn A"]).redact("Nguyễn A left")).toBe("[REDACTED_2] left");
    expect(redactor(["Ken", "Kenさん"]).redact("Kenさん、Ken")).toBe("[REDACTED_2]、[REDACTED_1]");
    // a decomposed tilde does not make a name one that matches inside words
    expect(redactor(["João".normalize("NFD")]).redact("Joãozinho")).toBe("Joãozinho");
  });
});

describe("content hash", () => {
  it("changes when the line is corrected — this is what expires a flag", () => {
    expect(hashLine("the ticket marks")).not.toBe(hashLine("the tick marks"));
  });
  it("is stable for identical text", () => {
    expect(hashLine("same words")).toBe(hashLine("same words"));
  });
});

// A wide window is only safe while the guard SAYS what it threw away: a line id
// outside the window is dropped without a word, and to the researcher that is
// indistinguishable from a transcript with nothing in it.
describe("answers the guard could not use", () => {
  // The scan is the app's oldest and most-used AI run, and all four of its drops
  // were silent: a reply of nothing but hallucinated quotes reported "nothing
  // marked", which reads as a quiet transcript rather than an unusable answer.
  it("counts a scan mark the guard threw away", async () => {
    const line = L(1, "I zoom right in on the chart");
    const reply = [
      { line_id: 1, lens: "emotion", quote: "zoom right in", note: "ok" },   // usable
      { line_id: 9, lens: "emotion", quote: "zoom", note: "no such line" },
      { line_id: 1, lens: "emotion", quote: "never said this", note: "not a substring" },
    ];
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({
      output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({ flags: reply }) }] }],
      usage: { input_tokens: 1, output_tokens: 1 },
    }), { status: 200 }));
    const r = await scanChunk({
      key: "k", model: DEFAULT_MODEL, lines: [line], lenses: ["emotion"], redaction: redactor([]),
    });
    expect(Object.values(r.flags).flat()).toHaveLength(1);
    expect(r.dropped).toBe(2);
  });

  it("counts a dropped proposal rather than passing it off as nothing found", () => {
    const codes = [{ name: "difficulty", def: "", excerpts: [] }];
    const lines = [L(1, "a"), L(2, "b")];
    const reply = [
      { line_start: 1, line_end: 2, code: "difficulty" },   // usable
      { line_start: 1, line_end: 99, code: "difficulty" },  // id never sent
      { line_start: 1, line_end: 2, code: "invented" },     // code never sent
    ];
    const kept = sanitizeSuggestReply(codes, lines, reply);
    expect(kept).toHaveLength(1);
    expect(reply.length - kept.length).toBe(2);   // what suggestChunk reports as `rejected`
  });
});

describe("chunking", () => {
  it("splits a transcript into windows, never sending the corpus at once", () => {
    // sized in tokens now, not counted in lines (see pack.ts) — so the property
    // that matters is that a long transcript is split at all, and that every
    // line survives the split exactly once and in order
    const lines = Array.from({ length: 600 }, (_, i) =>
      L(i + 1, "I zoom right in on the chart and trace along each bar because the labels blur"));
    const cs = chunksOf(lines);
    expect(cs.length).toBeGreaterThan(1);
    expect(cs.flat().map((l) => l.id)).toEqual(lines.map((l) => l.id));
  });

  it("sends redacted text, with ids so flags can be mapped back", () => {
    const out = renderChunk([L(7, "Ann said it was fine")], redactor(["Ann"]));
    expect(out).toBe("7\tP\t[REDACTED_1] said it was fine");
    expect(out).not.toContain("Ann");
  });
});

describe("scanChunk — what the model says is not trusted", () => {
  afterEach(() => vi.unstubAllGlobals());

  const lines = [L(1, "So Ann, how do you read a chart?", "R"), L(2, "I lost the ticket marks and honestly I hate this chart.")];
  const red = redactor(["Ann"]);
  const run = (flags: unknown[], lenses = ["transcription", "emotion"]) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(apiReply(flags)));
    return scanChunk({ key: "sk-x", model: DEFAULT_MODEL, lines, lenses, redaction: red });
  };

  it("keeps a genuine mark, tagged with its lens", async () => {
    const { flags } = await run([{ line_id: 2, lens: "transcription", quote: "ticket marks", note: "tick marks" }]);
    expect(flags[2]).toEqual([{ quote: "ticket marks", reason: "tick marks", lens: "transcription" }]);
  });

  it("keeps a notice from a different lens on the same line", async () => {
    const { flags } = await run([
      { line_id: 2, lens: "transcription", quote: "ticket marks", note: "tick marks" },
      { line_id: 2, lens: "emotion", quote: "I hate this chart", note: "frustration" },
    ]);
    expect(flags[2]).toHaveLength(2);
    expect(flags[2][1].lens).toBe("emotion");
  });

  it("keeps one mark per lens and quote: the second is the same finding, not an unusable answer", async () => {
    const { flags, dropped } = await run([
      { line_id: 2, lens: "emotion", quote: "I hate this chart", note: "frustration" },
      { line_id: 2, lens: "emotion", quote: "I hate this chart", note: "annoyance" },
    ]);
    expect(flags[2].map((f) => f.reason)).toEqual(["frustration"]);
    expect(dropped).toBe(0);
  });

  it("drops a mark from a lens that wasn't requested", async () => {
    const { flags } = await run([{ line_id: 2, lens: "desire", quote: "ticket marks", note: "x" }]);
    expect(flags[2]).toBeUndefined();
  });

  it("names the lines whose answer was unusable, so only they are retried", async () => {
    const { dropped, droppedIds } = await run([
      { line_id: 2, lens: "emotion", quote: "purple monkey", note: "invented" },
      { line_id: 1, lens: "emotion", quote: "how do you read", note: "fine" },
      { line_id: 99, lens: "emotion", quote: "x", note: "no such line" },
    ]);
    expect(dropped).toBe(2);
    expect([...droppedIds]).toEqual([2]);
  });

  it("drops a hallucinated quote that isn't in the line", async () => {
    const { flags } = await run([{ line_id: 2, lens: "emotion", quote: "purple monkey", note: "invented" }]);
    expect(flags[2]).toBeUndefined();
  });

  it("drops a mark ON a redaction placeholder — the model never saw the real name, so it cannot judge it", async () => {
    const { flags } = await run([{ line_id: 1, lens: "transcription", quote: "[REDACTED_1]", note: "looks odd" }]);
    expect(flags[1]).toBeUndefined(); // must NOT underline the participant's real name
  });

  it("drops a mark on a line that wasn't sent", async () => {
    const { flags } = await run([{ line_id: 999, lens: "emotion", quote: "whatever", note: "x" }]);
    expect(Object.keys(flags)).toHaveLength(0);
  });

  it("reports real usage from the API, not the estimate", async () => {
    const { usage } = await run([]);
    expect(usage).toMatchObject({ inTok: 100, outTok: 20 });
    expect(usage.costUsd).toBeCloseTo((100 / 1e6) * 1 + (20 / 1e6) * 6, 9); // Luna pricing
  });

  it("sends the redacted text, only the ticked lenses, and asks for strict JSON", async () => {
    const fetchMock = vi.fn().mockResolvedValue(apiReply([]));
    vi.stubGlobal("fetch", fetchMock);
    await scanChunk({ key: "sk-x", model: "gpt-5.6-sol", lines, lenses: ["emotion", "desire"], redaction: red });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/responses");
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.model).toBe("gpt-5.6-sol");
    expect(body.text.format).toMatchObject({ type: "json_schema", strict: true });
    expect(body.text.format.schema.properties.flags.items.properties.lens.enum).toEqual(["emotion", "desire"]);
    expect(body.input[0].content).toContain("[emotion]");
    expect(body.input[0].content).not.toContain("[transcription]");
    expect(body.input[1].content).not.toContain("Ann");
    expect(body.input[1].content).toContain("[REDACTED_1]");
  });

  // the fix field: a one-click repair is a WRITE into the transcript, so every
  // gate matters — see the validation block at the end of scanChunk
  it("keeps a usable fix on a transcription mark", async () => {
    const { flags } = await run([{ line_id: 2, lens: "transcription", quote: "ticket marks", note: "misheard", fix: "tick marks" }]);
    expect(flags[2]).toEqual([{ quote: "ticket marks", reason: "misheard", lens: "transcription", fix: "tick marks" }]);
  });

  it("drops a fix that merely repeats the quote — nothing to apply", async () => {
    const { flags } = await run([{ line_id: 2, lens: "transcription", quote: "ticket marks", note: "odd", fix: "ticket marks" }]);
    expect(flags[2]).toEqual([{ quote: "ticket marks", reason: "odd", lens: "transcription" }]); // mark survives, fix does not
  });

  it("drops a fix still holding an unknown placeholder — applying it would write [REDACTED_n] into the transcript", async () => {
    const { flags } = await run([{ line_id: 2, lens: "transcription", quote: "ticket marks", note: "x", fix: "[REDACTED_9] marks" }]);
    expect(flags[2]![0].fix).toBeUndefined();
  });

  it("restores a KNOWN placeholder inside the fix, same as the quote", async () => {
    const { flags } = await run([{ line_id: 1, lens: "transcription", quote: "read a chart", note: "x", fix: "read [REDACTED_1]'s chart" }]);
    expect(flags[1]![0].fix).toBe("read Ann's chart");
  });

  it("ignores a fix on a non-transcription lens — strict schema forces the field, only this lens gives it meaning", async () => {
    const { flags } = await run([{ line_id: 2, lens: "emotion", quote: "I hate this chart", note: "frustration", fix: "I love this chart" }]);
    expect(flags[2]).toEqual([{ quote: "I hate this chart", reason: "frustration", lens: "emotion" }]);
  });
});

describe("lenses", () => {
  it("cover the proposed set, transcription first", () => {
    expect(LENSES.map((l) => l.id)).toEqual(
      ["transcription", "emotion", "evaluation", "desire", "workaround", "tension", "invivo"]);
  });
  it("the system prompt includes exactly the requested scans", () => {
    const sys = buildSystem(["tension", "invivo"]);
    expect(sys).toContain("[tension]");
    expect(sys).toContain("[invivo]");
    expect(sys).not.toContain("[emotion]");
  });
});

describe("models", () => {
  it("defaults to the cheap tier — transcripts are long and this task is shallow", () => {
    expect(DEFAULT_MODEL).toBe("gpt-5.6-luna");
    expect(modelOf(DEFAULT_MODEL).name).toBe("Luna");
  });
  it("exposes all three tiers with their real ids", () => {
    expect(MODELS.map((m) => m.id)).toEqual(["gpt-5.6-luna", "gpt-5.6-terra", "gpt-5.6-sol"]);
  });
  it("falls back rather than throwing on an unknown id (a stale saved setting)", () => {
    expect(modelOf("gpt-4-turbo").id).toBe("gpt-5.6-luna");
  });
  it("prices a call", () => {
    // Luna: $1/1M in, $6/1M out
    expect(costOf(modelOf("gpt-5.6-luna"), 1_000_000, 1_000_000)).toBeCloseTo(7, 6);
  });
});

it("placeholders never reach the codebook or the merge review", async () => {
  const { redactor } = await import("./redact");
  const { sanitizeDescribeReply } = await import("./describe");
  const { sanitizeMergeReply } = await import("./dedupe");
  const r = redactor(["Ann Lee"]);
  const token = r.redact("Ann Lee");
  expect(token).not.toContain("Ann");

  // the model is told to refine the existing definition, which it was handed
  // redacted — so it echoes the token straight back
  const [draft] = sanitizeDescribeReply(
    [{ name: "trust", def: "", excerpts: [] }],
    [{ code: "trust", definition: `The pattern ${token} described.` }], r);
  expect(draft.definition).toBe("The pattern Ann Lee described.");

  const [prop] = sanitizeMergeReply(
    [{ name: "a", def: "", excerpts: [] }, { name: "b", def: "", excerpts: [] }],
    [{ from: "a", into: "b", rationale: `Both are ${token}'s point.`, tier: "overlap" }], r);
  expect(prop.rationale).toBe("Both are Ann Lee's point.");
});

it("a summary payload redacts the event type and the excerpt ref, not just the free text", async () => {
  const { redactor } = await import("./redact");
  const { renderSummaryPayload } = await import("./summarize");
  const r = redactor(["Ann"]);
  // both fields are study-authored: the type comes from an events CSV column or
  // the add-event modal, the ref carries the transcript name
  const out = renderSummaryPayload(
    [{ time: "0:01", type: "Ann arrives", text: "" }],
    [{ code: "x", ref: "Ann-interview 0:02", excerpt: "hello" }],
    "", r);
  expect(out).not.toContain("Ann");
});

describe("cluster sanitize (Code map grouping)", () => {
  it("keeps only real codes, one group each, drops thin groups, restores redactions", async () => {
    const { sanitizeClusterReply } = await import("./cluster");
    const { redactor } = await import("./redact");
    const r = redactor(["Ann"]);
    const token = r.redact("Ann");
    const codes = ["a", "b", "c", "d"].map((name) => ({ name, def: "", excerpts: [] }));
    const out = sanitizeClusterReply(codes, [
      { name: `${token}'s things`, codes: ["a", "b", "ghost"], rationale: `About ${token}.` },
      { name: "double dip", codes: ["b", "c"], rationale: "" },   // b already taken -> only c left -> drops
      { name: "solo", codes: ["d"], rationale: "" },              // fewer than 2 -> drops
    ], r);
    expect(out).toHaveLength(1);
    expect(out[0].codes).toEqual(["a", "b"]);
    expect(out[0].name).toBe("Ann's things");
    expect(out[0].rationale).toBe("About Ann.");
  });
});


describe("reconcile sanitize (cluster plan)", () => {
  it("clusters: one per code, survivor in members, collisions drop newName, thin drops", async () => {
    const { sanitizeClusters } = await import("./reconcile");
    const { redactor } = await import("./redact");
    const r = redactor(["Ann"]);
    const token = r.redact("Ann");
    const codes = ["a", "b", "c", "d", "outside"].map((name) => ({ name, def: "", excerpts: [] }));
    const out = sanitizeClusters(codes, [
      { survivor: "b", codes: ["a", "b", "ghost"], newName: "", rationale: `${token} said.` },
      { survivor: "x", codes: ["c", "d"], newName: "Outside", rationale: "" }, // bad survivor -> first member; newName collides with 'outside' -> dropped
      { survivor: "d", codes: ["d", "b"], newName: "", rationale: "" },        // d and b already taken -> thin -> drops
    ], r);
    expect(out).toHaveLength(2);
    expect(out[0].survivor).toBe("b");
    expect(out[0].codes).toEqual(["a", "b"]);
    expect(out[0].rationale).toBe("Ann said.");
    expect(out[1].survivor).toBe("c");
    expect(out[1].newName).toBeUndefined();
  });
  it("actions: rename/remove only, clustered codes excluded by the caller contract", async () => {
    const { sanitizeActions } = await import("./reconcile");
    const codes = ["a", "b"].map((name) => ({ name, def: "", excerpts: [] }));
    const out = sanitizeActions(codes, [
      { code: "a", action: "rename", newName: "clearer a", rationale: "" },
      { code: "a", action: "remove", rationale: "" },        // second action -> drops
      { code: "ghost", action: "remove", rationale: "" },    // unknown -> drops
      { code: "b", action: "rename", newName: "b", rationale: "" }, // rename to itself -> drops
    ]);
    expect(out.map((a) => `${a.code}:${a.action}`)).toEqual(["a:rename"]);
  });
  it("actions: a rename landing on another code (or an avoided/duplicate name) drops — it would apply as a silent merge", async () => {
    const { sanitizeActions } = await import("./reconcile");
    const codes = ["a", "b", "c", "d"].map((name) => ({ name, def: "", excerpts: [] }));
    const out = sanitizeActions(codes, [
      { code: "a", action: "rename", newName: "B", rationale: "" },       // norm-collides with code b -> drops
      { code: "b", action: "rename", newName: "taken", rationale: "" },   // in avoid -> drops
      { code: "c", action: "rename", newName: "fresh", rationale: "" },   // ok
      { code: "d", action: "rename", newName: "Fresh", rationale: "" },   // duplicate of an earlier grant -> drops
    ], undefined, new Set(["taken"]));
    expect(out.map((a) => a.code)).toEqual(["c"]);
  });
  it("clusters: a CASE-ONLY newName of the survivor is a real rename and survives the boundary", async () => {
    const { sanitizeClusters } = await import("./reconcile");
    const codes = ["API Friction", "api pain"].map((name) => ({ name, def: "", excerpts: [] }));
    const out = sanitizeClusters(codes, [
      { survivor: "API Friction", codes: ["API Friction", "api pain"], newName: "API friction", rationale: "" },
    ]);
    expect(out[0].newName).toBe("API friction");
  });
  it("scoped rerun replaces pending clusters that intersect the subset", async () => {
    const { mergeScopedClusters } = await import("./reconcile");
    const pending = [
      { survivor: "a", codes: ["a", "b"], rationale: "" },
      { survivor: "x", codes: ["x", "y"], rationale: "" },
    ];
    const out = mergeScopedClusters(pending, new Set(["b", "q"]), [
      { survivor: "q", codes: ["q", "b"], rationale: "" },
    ]);
    expect(out.map((c) => c.survivor)).toEqual(["x", "q"]);
  });
});

describe("focus reconcile boundaries", () => {
  const mk = (names: string[]) => names.map((name) => ({ name, def: "", excerpts: [] }));
  it("focus clusters: context-only drops, bad survivor drops, one cluster per code", async () => {
    const { sanitizeFocusClusters } = await import("./reconcile");
    const all = mk(["f1", "f2", "c1", "c2", "c3"]);
    const focus = new Set(["f1", "f2"]);
    const out = sanitizeFocusClusters(all, focus, [
      { survivor: "c1", codes: ["c1", "c2"], rationale: "" },          // context-only -> drops
      { survivor: "ghost", codes: ["f1", "c1"], rationale: "" },       // survivor not a member -> drops
      { survivor: "c3", codes: ["f1", "c3"], newName: "c2", rationale: "" }, // newName collides outside -> name dropped, cluster kept
      { survivor: "f2", codes: ["f2", "c3"], rationale: "" },          // c3 already taken -> thin -> drops
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].survivor).toBe("c3");
    expect(out[0].newName).toBeUndefined();
  });
  it("landing: pending clusters touching fresh members drop whole", async () => {
    const { mergeFocusResults } = await import("./reconcile");
    const pending = [
      { survivor: "x", codes: ["x", "y"], rationale: "" },   // x touched by fresh -> drops whole
      { survivor: "p", codes: ["p", "q"], rationale: "" },   // untouched -> stays
    ];
    const pendingActions = [
      { code: "f1", action: "rename" as const, newName: "z", rationale: "" }, // focus -> superseded
      { code: "p", action: "rename" as const, newName: "pp", rationale: "" }, // untouched -> stays
    ];
    const fresh = { clusters: [{ survivor: "x", codes: ["f1", "x"], rationale: "" }], actions: [] };
    const out = mergeFocusResults(pending, pendingActions, fresh, new Set(["f1", "f2"]), ["f1", "f2", "x", "y", "p", "q"]);
    expect(out.clusters.map((c) => c.survivor)).toEqual(["p", "x"]);
    expect(out.actions.map((a) => a.code)).toEqual(["p"]);
    expect(out.replaced).toBe(2);
  });
  it("landing: refusals never leave a focus proposal holding only context codes", async () => {
    const { mergeFocusResults } = await import("./reconcile");
    const { pairKey } = await import("../sweep");
    // focus A; the model proposes A, B, C under B, and A–B was turned down:
    // trimmed by the store's rule that would offer B + C, neither of them asked about
    const pendingActions = [{ code: "C", action: "remove" as const, rationale: "" }];
    const fresh = { clusters: [{ survivor: "B", codes: ["A", "B", "C"], rationale: "" }], actions: [] };
    const out = mergeFocusResults([], pendingActions, fresh, new Set(["A"]), ["A", "B", "C"], new Set([pairKey("A", "B")]));
    expect(out.actions.map((a) => a.code)).toEqual(["C"]);
    // what goes on to the store carries no context-only merge to land
    expect(out.clusters.every((c) => c.codes.includes("A"))).toBe(true);
  });
  it("landing: refusal trimming is judged against the focus asked about, reviewed or not", async () => {
    const { mergeFocusResults } = await import("./reconcile");
    const { pairKey } = await import("../sweep");
    const fresh = { clusters: [{ survivor: "B", codes: ["A", "B", "C"], rationale: "" }], actions: [] };
    // the model did not echo A as reviewed
    const out = mergeFocusResults([], [], fresh, new Set(), ["A", "B", "C"], new Set([pairKey("A", "B")]), new Set(["A"]));
    // what the store trims from here is A and B, refused: nothing about C alone
    expect(out.clusters.map((c) => c.codes)).toEqual([["A", "B"]]);
  });
  it("landing: an answer none of which can land evicts nothing, and says it replaced nothing", async () => {
    const { mergeFocusResults } = await import("./reconcile");
    const { pairKey } = await import("../sweep");
    const pendingActions = [{ code: "A", action: "remove" as const, rationale: "" }];
    // every proposal about a code renamed while it ran
    const stale = mergeFocusResults([], pendingActions, { clusters: [{ survivor: "B", codes: ["A", "B"], rationale: "" }], actions: [] },
      new Set(["A"]), ["A", "B2"]);
    expect([stale.actions.length, stale.replaced]).toEqual([1, 0]);
    // every proposal refused
    const refused = mergeFocusResults([], pendingActions, { clusters: [{ survivor: "B", codes: ["A", "B"], rationale: "" }], actions: [] },
      new Set(["A"]), ["A", "B"], new Set([pairKey("A", "B")]));
    expect([refused.actions.map((a) => a.code), refused.replaced]).toEqual([["A"], 0]);
    // every proposal thrown away at the boundary (invented codes)
    const junk = mergeFocusResults([], pendingActions, { clusters: [], actions: [], unusable: 1 }, new Set(["A"]), ["A", "B"]);
    expect([junk.actions.map((a) => a.code), junk.replaced]).toEqual([["A"], 0]);
  });
  it("landing: a fresh ACTION also evicts the pending work on its code", async () => {
    const { mergeFocusResults } = await import("./reconcile");
    const pending = [{ survivor: "x", codes: ["x", "y"], rationale: "" }];
    const fresh = {
      clusters: [],
      actions: [{ code: "x", action: "rename" as const, newName: "z", rationale: "" }],
    };
    // x was NOT echoed as reviewed, but the fresh action on it must still win
    const out = mergeFocusResults(pending, [], fresh, new Set(), ["x", "y"]);
    expect(out.clusters).toHaveLength(0);
    expect(out.actions.map((a) => a.code)).toEqual(["x"]);
  });
  it("landing: an UNREVIEWED focus code's pending work survives the model's oversight", async () => {
    const { mergeFocusResults } = await import("./reconcile");
    const pending = [{ survivor: "b", codes: ["a", "b"], rationale: "" }];
    // focus was {a}; the model neither echoed nor proposed anything for it —
    // the caller passes only the exactly-once-reviewed set (empty here)
    const out = mergeFocusResults(pending, [], { clusters: [], actions: [] }, new Set(), ["a", "b"]);
    expect(out.clusters.map((c) => c.survivor)).toEqual(["b"]);
    expect(out.replaced).toBe(0);
  });
  it("landing: an answer about a code renamed mid-run evicts nothing it will not replace", async () => {
    const { mergeFocusResults } = await import("./reconcile");
    // B+C pending; the run was about A, which became A2 while it ran, and the
    // answer proposes A+B. Without A it is a one-member cluster the landing
    // throws away, so B+C must stay. Same for actions: one on the gone code,
    // and a rename of C onto a name B already holds.
    const pending = [{ survivor: "B", codes: ["B", "C"], rationale: "" }];
    const pendingActions = [{ code: "C", action: "remove" as const, rationale: "" }];
    const fresh = {
      clusters: [{ survivor: "B", codes: ["A", "B"], rationale: "" }],
      actions: [
        { code: "A", action: "remove" as const, rationale: "" },
        { code: "C", action: "rename" as const, newName: "b", rationale: "" },
      ],
    };
    const out = mergeFocusResults(pending, pendingActions, fresh, new Set(["A"]), ["A2", "B", "C"]);
    expect(out.clusters).toEqual(pending);
    expect(out.actions).toEqual(pendingActions);
    expect(out.replaced).toBe(0);
    expect(out.fresh).toEqual({ clusters: [], actions: [] });
  });
  it("landing: a focus cluster that lost its focus member mid-run drops whole", async () => {
    const { mergeFocusResults } = await import("./reconcile");
    // B+D pending; the run was about A (B, C as context), A became A2, and the
    // answer is A+B+C. What remains, B+C, is context only: nobody asked.
    const pending = [{ survivor: "B", codes: ["B", "D"], rationale: "" }];
    const answer = { clusters: [{ survivor: "B", codes: ["A", "B", "C"], rationale: "" }], actions: [] };
    const out = mergeFocusResults(pending, [], answer, new Set(["A"]), ["A2", "B", "C", "D"]);
    expect(out.clusters).toEqual(pending);
    expect(out.fresh.clusters).toEqual([]);
  });
});

describe("focus landing and refused pairs", () => {
  it("a refused pair in the answer evicts no pending work", async () => {
    const { mergeFocusResults } = await import("./reconcile");
    const { pairKey } = await import("../sweep");
    const pending = [{ survivor: "B", codes: ["B", "C"], rationale: "" }];
    const answer = { clusters: [{ survivor: "A", codes: ["A", "B"], rationale: "" }], actions: [] };
    const out = mergeFocusResults(pending, [], answer, new Set(["A"]), ["A", "B", "C"], new Set([pairKey("A", "B")]));
    expect(out.clusters).toContainEqual(pending[0]);
    expect(out.replaced).toBe(0);
    // the answer itself still goes on, for the store to refuse and count
    expect(out.fresh.clusters).toHaveLength(1);
  });
});

describe("plan strip", () => {
  it("renameTaken names a code made since the plan landed, never the code itself", async () => {
    const { renameTaken } = await import("./reconcile");
    const ren = { code: "A", action: "rename" as const, newName: "Access barriers", rationale: "" };
    expect(renameTaken(["A", "B"], ren)).toBeUndefined();
    expect(renameTaken(["A", "access barriers"], ren)).toBe("access barriers");
    // a case-only rename is not a collision with itself
    expect(renameTaken(["access"], { code: "access", action: "rename", newName: "Access", rationale: "" })).toBeUndefined();
    expect(renameTaken(["A", "B"], { code: "A", action: "remove", rationale: "" })).toBeUndefined();
  });
  it("dropAction removes the row by code, so a rewritten plan still loses it", async () => {
    const { dropAction } = await import("./reconcile");
    const plan = [
      { code: "a", action: "rename" as const, newName: "a2", rationale: "" },
      { code: "b", action: "remove" as const, rationale: "" },
    ];
    // the store hands back CLONES after any apply; identity is gone, code is not
    const rewritten = plan.map((x) => ({ ...x }));
    expect(dropAction(rewritten, "a").map((x) => x.code)).toEqual(["b"]);
    expect(dropAction(rewritten, "missing")).toHaveLength(2);
  });
});

describe("find similar (semantic pass)", () => {
  it("renders and counts redactions across the whole semantic payload", async () => {
    const { similarPayload } = await import("./similar");
    const payload = similarPayload(
      { name: "hard to read", def: "Small labels", excerpts: ["Ann leaned closer"] },
      [
        { name: "needs zoom", def: "Ann enlarges the interface" },
        { name: "fatigue", def: "Eyes feel tired" },
      ],
      redactor(["Ann"]),
    );

    expect(payload.text).toContain("- [REDACTED_1] leaned closer");
    expect(payload.text).toContain("- needs zoom: [REDACTED_1] enlarges the interface");
    expect(payload.redactions).toBe(2);
  });

  it("keeps only real codes, drops the focus code and duplicates, bands unknown values down", async () => {
    const { sanitizeMatches } = await import("./similar");
    const out = sanitizeMatches("difficult to see", ["small text", "needs zoom", "belonging"], [
      { code: "needs zoom", band: "related", why: "a remedy for the same problem" },
      { code: "small text", band: "very", why: "same perceptual struggle" },
      { code: "small text", band: "very", why: "duplicate row" },      // dedupes
      { code: "Difficult To See", band: "very", why: "the focus itself" }, // norm-equal focus -> drops
      { code: "ghost", band: "very", why: "never sent" },              // unknown -> drops
      { code: "belonging", band: "wild", why: "" },                    // unknown band -> related
    ]);
    expect(out.map((m) => `${m.name}:${m.band}`)).toEqual([
      "small text:very", "needs zoom:related", "belonging:related",
    ]);
    expect(out[2].why).toBe("the AI judged these close"); // never an empty reason
  });
});

describe("locating a run's proposals on the map", () => {
  it("finds the fresh clusters by membership, not by position", async () => {
    const { haloIdsFor } = await import("./reconcile");
    // live clusters carry the ids the store stamped on them; the answer is
    // those ids, not positions in this list
    const live = [
      { cid: 7, survivor: "x", codes: ["x", "y"], rationale: "" },        // pre-existing
      { cid: 8, survivor: "a", codes: ["b", "a"], rationale: "" },        // fresh, members reordered
      { cid: 9, survivor: "p", codes: ["p", "q"], rationale: "" },        // pre-existing
      { cid: 10, survivor: "c", codes: ["c", "d", "e"], rationale: "" },  // fresh
    ];
    const fresh = [
      { survivor: "a", codes: ["a", "b"], rationale: "" },
      { survivor: "c", codes: ["e", "d", "c"], rationale: "" },
    ];
    expect(haloIdsFor(live, fresh)).toEqual(["halo:8", "halo:10"]);
    expect(haloIdsFor(live, [])).toEqual([]);
    // a proposal that did not survive the landing has no halo to show
    expect(haloIdsFor(live, [{ survivor: "z", codes: ["z", "w"], rationale: "" }])).toEqual([]);
    // a cluster from a project written before ids falls back to its position
    expect(haloIdsFor([{ survivor: "a", codes: ["a", "b"], rationale: "" }], fresh)).toEqual(["halo:i0"]);
  });
});

describe("arguing against a merge", () => {
  it("asks for the case against, and lets the model find none", async () => {
    const { argueAgainst, estimateAgainstTokens } = await import("./reconcile");
    const { redactor } = await import("./redact");
    const red = redactor([]);
    const codes = [
      { name: "difficult to see", def: "", excerpts: ["the labels are tiny"] },
      { name: "hard to see", def: "", excerpts: ["hard to see the boundary"] },
    ];
    // the payload is the same one the merge scan discloses, so the cost note
    // in the map can be trusted
    expect(estimateAgainstTokens(codes, red)).toBeGreaterThan(0);

    const calls: { system: string; user: string }[] = [];
    const orig = globalThis.fetch;
    globalThis.fetch = (async (_u: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string);
      calls.push({ system: body.input?.[0]?.content ?? "", user: body.input?.[1]?.content ?? "" });
      return new Response(JSON.stringify({
        output: [
          { type: "reasoning", id: "rs_1", summary: [] },
          { type: "message", role: "assistant", content: [{ type: "output_text",
            text: JSON.stringify({ against: "One is the whole chart, one is a boundary.", weak: false }) }] },
        ],
        usage: { input_tokens: 10, output_tokens: 5 },
      }), { status: 200 });
    }) as typeof fetch;
    try {
      const r = await argueAgainst({ key: "k", model: "gpt-5.6-luna", codes, redaction: red });
      expect(r.against).toContain("boundary");
      expect(r.weak).toBe(false);
      // the prompt has to ask for the case AGAINST, and permit finding none
      expect(calls[0].system).toMatch(/argue against/i);
      expect(calls[0].system).toMatch(/no real case/i);
    } finally { globalThis.fetch = orig; }
  });
});

describe("what a consolidation run is allowed to propose", () => {
  it("tells the model what is permitted, in its own words", async () => {
    const { asksSuffix, DEFAULT_ASKS } = await import("./reconcile");
    const dflt = asksSuffix(DEFAULT_ASKS);
    expect(dflt).toMatch(/propose merge clusters and "rename" actions/);
    expect(dflt).toMatch(/Do NOT propose "remove" actions/);
    // everything ticked leaves nothing to forbid
    expect(asksSuffix({ merge: true, rename: true, remove: true })).not.toMatch(/Do NOT/);
    // and one alone forbids the other two
    expect(asksSuffix({ merge: false, rename: false, remove: true }))
      .toMatch(/propose "remove" actions\. Do NOT propose merge clusters or "rename" actions/);
  });

  it("drops anything the researcher did not ask for, whatever the model returns", async () => {
    const { reconcileCodes } = await import("./reconcile");
    const { redactor } = await import("./redact");
    const codes = [
      { name: "a", def: "", excerpts: ["one"] },
      { name: "b", def: "", excerpts: ["two"] },
      { name: "c", def: "", excerpts: ["three"] },
    ];
    const reply = {
      clusters: [{ survivor: "a", codes: ["a", "b"], newName: "", rationale: "same" }],
      actions: [
        { code: "c", action: "rename", newName: "c sharper", rationale: "clearer" },
        { code: "a", action: "remove", newName: "", rationale: "nothing of its own" },
      ],
    };
    const orig = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({
      output: [
        { type: "reasoning", id: "rs_1", summary: [] },
        { type: "message", role: "assistant", content: [{ type: "output_text", text: JSON.stringify(reply) }] },
      ],
      usage: { input_tokens: 10, output_tokens: 5 },
    }), { status: 200 })) as typeof fetch;
    try {
      const red = redactor([]);
      // renames only: the cluster and the removal are discarded at the boundary
      const only = await reconcileCodes({ key: "k", model: "m", codes, redaction: red,
        asks: { merge: false, rename: true, remove: false } });
      expect(only.plan.clusters).toHaveLength(0);
      expect(only.plan.actions.map((a) => a.action)).toEqual(["rename"]);

      // and with removals permitted, the removal survives
      const all = await reconcileCodes({ key: "k", model: "m", codes, redaction: red,
        asks: { merge: true, rename: true, remove: true } });
      expect(all.plan.clusters).toHaveLength(1);
      expect(all.plan.actions.map((a) => a.action).sort()).toEqual(["rename"]); // "a" is clustered, so no separate action
    } finally { globalThis.fetch = orig; }
  });
});

// The codebook is split out of the window so it can carry a cache breakpoint.
// The consent gate still previews the joined string, so the split is only
// honest while the two halves are byte-for-byte what was always sent.
describe("splitting the payload for the cache", () => {
  const red = redactor([]);
  const codes = [{ name: "difficulty", def: "cannot read it", excerpts: ["I zoom in"] }];
  const lines = [L(1, "I zoom right in"), L(2, "the labels blur")];

  it("joins back to exactly the string the preview shows", () => {
    expect(`${renderCodebook(codes, red)}\n\n${renderWindow(lines, red)}`)
      .toBe(renderSuggestChunk(lines, codes, red));
  });

  it("keeps the [context] tag on the window half, where the guard reads it", () => {
    const ctx = new Set(["P"]);
    expect(renderWindow(lines, red, ctx)).toContain("[context]");
    expect(renderCodebook(codes, red)).not.toContain("[context]");
  });

  // A write bills at 1.25x against a read at 0.1x, so asking on one request
  // costs more than not asking; and below the API's minimum the breakpoint is
  // accepted but never hits, which is the write premium for nothing.
  it("only asks for caching where it can pay for itself", () => {
    const big = "x".repeat(MIN_CACHEABLE_TOKENS * 4 + 40);
    expect(worthCaching(big, 1)).toBe(false);      // single request
    expect(worthCaching("tiny", 9)).toBe(false);   // under the minimum
    expect(worthCaching(big, 2)).toBe(true);
  });
});

// A cache READ bills at 0.1x and a cache WRITE at 1.25x. Counting a write as
// ordinary input made the first request of every cached run — the one that
// always pays the premium — read cheaper than it was.
describe("what a cached request cost", () => {
  const m = modelOf(DEFAULT_MODEL);
  it("prices fresh, cached and written input separately", () => {
    const fresh = costOf(m, 1000, 0);
    expect(costOf(m, 1000, 0, 1000)).toBeCloseTo(fresh * 0.1, 10);   // all read
    expect(costOf(m, 1000, 0, 0, 1000)).toBeCloseTo(fresh * 1.25, 10); // all written
  });

  it("never prices a subset larger than the input it came from", () => {
    expect(costOf(m, 100, 0, 999, 999)).toBeCloseTo(costOf(m, 100, 0, 100, 0), 10);
    expect(costOf(m, 0, 0, 50, 50)).toBe(0);
  });
});

// The guard that lets a withheld speaker (or a discontiguous selection) be
// packed as one window instead of one request per surviving line. Its twin in
// find.test.ts was tested; this one shipped without a test, which is the rule I
// wrote down after the last time an untested claim turned out to be false.
describe("a proposal must not span lines that were not sent", () => {
  const codes = [{ name: "difficulty", def: "", excerpts: [] }];
  const sent = [L(10, "I zoom in"), L(12, "then I give up")];   // 11 withheld
  const omitted = new Set([11]);
  const p = (a: number, b: number) => ({ line_start: a, line_end: b, code: "difficulty" });

  it("drops a proposal that bridges a withheld line", () => {
    expect(sanitizeSuggestReply(codes, sent, [p(10, 12)], undefined, omitted)).toEqual([]);
  });

  it("keeps the same proposal when nothing was withheld", () => {
    expect(sanitizeSuggestReply(codes, sent, [p(10, 12)])).toHaveLength(1);
  });

  it("keeps single-line proposals either side of the gap", () => {
    expect(sanitizeSuggestReply(codes, sent, [p(10, 10), p(12, 12)], undefined, omitted)).toHaveLength(2);
  });
});

// A code name that is also an Object.prototype member resolves through the
// prototype after it is deleted, so a truthiness check said it still existed.
describe("a code named like an Object member", () => {
  it("is not treated as present just because Object.prototype has it", () => {
    const book: Record<string, unknown> = {};
    expect(!!book["toString"]).toBe(true);          // the bug, in one line
    expect(Object.hasOwn(book, "toString")).toBe(false);  // the guard
  });
});
