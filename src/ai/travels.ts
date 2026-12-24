// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// What a run sends WITHOUT redaction. Code names, section labels and the
// [terms] of a contextualize brief go out as written, on purpose: the model has
// to name them back exactly, and a placeholder cannot be named back. That was
// said once, in Settings → AI, and nowhere near the Send button — so a code
// called "Maya's trick" took a participant's name past a redaction list that
// held "Maya", from a gate whose "redacted N" said the opposite. The gate now
// names these fields and catches redaction terms hiding in them.
import { redactor, splitTerms } from "./redact";

/** One kind of unredacted material in a run, e.g. the code names it sends. */
export interface TravelField { what: string; plural: string; values: string[] }

export interface TermHit { what: string; value: string; term: string }

/** Every (field value, redaction term) pair where redaction WOULD have replaced
    the term had the value gone through it. The redactor's own matcher, one term
    at a time, so this agrees exactly with what redaction catches elsewhere:
    whole words in spaced scripts, bare matches in CJK. */
export function termsInPlain(fields: TravelField[], terms: string[]): TermHit[] {
  const list = [...new Set(splitTerms(terms))];
  if (!list.length) return [];
  // building a matcher takes milliseconds, and the gate asks again on every tick:
  // one for the whole list first, and one per term only where that finds something
  const all = redactor(list);
  let one: { term: string; r: ReturnType<typeof redactor> }[] | undefined;
  const hits: TermHit[] = [];
  for (const f of fields) {
    for (const value of new Set(f.values)) {
      if (!all.count(value)) continue;
      one ??= list.map((term) => ({ term, r: redactor([term]) }));
      for (const { term, r } of one) if (r.count(value) > 0) hits.push({ what: f.what, value, term });
    }
  }
  return hits;
}

/** "11 code names and 4 section labels" — the fields that are not empty. */
export function travelSummary(fields: TravelField[]): string {
  const parts = fields
    .map((f) => ({ f, n: new Set(f.values).size }))
    .filter(({ n }) => n > 0)
    .map(({ f, n }) => `${n} ${n === 1 ? f.what : f.plural}`);
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}
