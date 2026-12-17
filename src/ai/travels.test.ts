// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// The gate's "Travels as written" warning has to agree with the redactor: a
// term it misses is a name that leaves unannounced, and a term it flags that
// redaction would not have touched teaches the researcher to ignore it.
import { describe, expect, it } from "vitest";
import { termsInPlain, travelSummary } from "./travels";

const codes = (...values: string[]) => ({ what: "code name", plural: "code names", values });

describe("redaction terms in unredacted fields", () => {
  it("finds a term inside a code name, case-insensitively", () => {
    expect(termsInPlain([codes("Maya’s trick", "zoom")], ["maya"]))
      .toEqual([{ what: "code name", value: "Maya’s trick", term: "maya" }]);
  });

  it("matches whole words only in spaced scripts, as the redactor does", () => {
    // "Ann" inside "Annotation" is not the name, and redaction leaves it too
    expect(termsInPlain([codes("Annotation habits")], ["Ann"])).toEqual([]);
  });

  it("matches non-ASCII and unspaced CJK terms", () => {
    expect(termsInPlain([codes("José's workaround")], ["José"])).toHaveLength(1);
    expect(termsInPlain([codes("田中さんの工夫")], ["田中"])).toHaveLength(1);
  });

  it("names each hit once per value and term, across fields", () => {
    const hits = termsInPlain([
      codes("Beacon menu", "Beacon menu"),
      { what: "section label", plural: "section labels", values: ["task: Beacon"] },
    ], ["Beacon", " ", "Beacon"]);
    expect(hits.map((h) => `${h.what}|${h.value}`)).toEqual(["code name|Beacon menu", "section label|task: Beacon"]);
  });

  it("says nothing without terms", () => {
    expect(termsInPlain([codes("Maya")], [])).toEqual([]);
  });
});

describe("the travels-as-written summary", () => {
  it("counts distinct values and skips empty fields", () => {
    expect(travelSummary([codes("a", "b", "a")])).toBe("2 code names");
    expect(travelSummary([codes("a"), { what: "term", plural: "terms", values: [] }])).toBe("1 code name");
    expect(travelSummary([codes("a", "b"), { what: "section label", plural: "section labels", values: ["x"] },
      { what: "term", plural: "terms", values: ["[A]", "[B]"] }])).toBe("2 code names, 1 section label and 2 terms");
  });
});
