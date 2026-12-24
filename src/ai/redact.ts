// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Pseudonymize before anything leaves the device.
//
// No NER heuristic: guessing at names from capitalization is both noisy and
// quietly unsafe — the miss you don't see is a participant's real name in a
// third party's logs. The researcher already KNOWS their participants' names,
// their sites, and their employers, so they type them in once and we substitute
// exactly. Boring, auditable, and it can't silently under-redact.
//
// ponytail: whole-word, case- and encoding-insensitive, longest-first. Add fuzzy matching only
// if real transcripts show spelling variants that slip through.

export interface Redaction {
  redact: (text: string) => string;
  restore: (text: string) => string; // map placeholders back for anything shown to the user
  count: (text: string) => number;
  hasPlaceholder: (text: string) => boolean; // did the model quote redacted text back at us?
}

const PLACEHOLDER_RE = /\[REDACTED_\d+\]/;

// Model output that a person reads, or that lands in the codebook, must come
// back through the map — the placeholder is meaningless to the reader and
// permanent once it's written into a definition or exported. Optional so the
// sanitizers stay callable from tests without building a redactor.
export const restore = (r: Redaction | undefined, text: string) => (r ? r.restore(text) : text);

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// One name, however it was typed: accents composed or not (macOS file names
// are not), a straight or curled apostrophe, any run of spaces (Japanese uses
// a full-width one). They look the same on screen, so a miss would be silent.
const canon = (s: string) => s.normalize("NFC").toLowerCase().replace(/[’ʼ]/g, "'").replace(/\s+/g, " ");
const spellings = (t: string) => `(?:${[...new Set([t.normalize("NFC"), t.normalize("NFD")])]
  .map((f) => esc(f).replace(/['’ʼ]/g, "['’ʼ]").replace(/\s+/g, "\\s+")).join("|")})`;

/** The names in a typed or pasted list: commas (Japanese ones too), semicolons,
    new lines or tabs between them. The one place that decides, for the Settings
    field and for everything that uses a stored list: a list read as ONE term
    matches nothing, and every name in it goes out. */
export const splitTerms = (terms: string[]): string[] =>
  terms.flatMap((t) => t.split(/[,;，；、\r\n\t]+/)).map((t) => t.trim()).filter(Boolean);

export function redactor(terms: string[]): Redaction {
  const hasPlaceholder = (t: string) => PLACEHOLDER_RE.test(t);
  const list = splitTerms(terms);
  if (!list.length) {
    return { redact: (t) => t, restore: (t) => t, count: () => 0, hasPlaceholder };
  }
  // Number by the order they were typed (so a placeholder means the same thing
  // tomorrow), but MATCH longest-first so "Ann Lee" wins over "Ann".
  const placeholder = new Map<string, string>(); // canon(term) -> [REDACTED_n]
  const back = new Map<string, string>();
  list.forEach((t, i) => {
    const p = `[REDACTED_${i + 1}]`;
    placeholder.set(canon(t), p);
    back.set(p, t);
  });
  const byLength = [...list].sort((a, b) => b.length - a.length);
  // NOT \b: JS \b only knows [A-Za-z0-9_], so a term starting or ending in a
  // non-ASCII letter (José, Łukasz, 田中) never matched and the real name went to
  // the API unredacted. Unicode lookarounds are the word boundary instead; terms
  // in scripts written without spaces (CJK) match bare — there is no boundary to
  // find, and over-redacting beats leaking.
  // The same letters end a spaced-script name too: "Kenさん" is Ken, and so is
  // the "_" of a file name ("P01_Maya"), so neither counts as part of a word.
  const UNSPACED = "[\\p{scx=Han}\\p{scx=Hira}\\p{scx=Kana}\\p{scx=Hang}\\p{scx=Thai}\\p{scx=Laoo}\\p{scx=Khmr}\\p{scx=Mymr}]";
  const NOSPACE = new RegExp(UNSPACED, "u");
  const W = `(?!${UNSPACED})[\\p{L}\\p{N}]`;
  const pat = (t: string) => (NOSPACE.test(t) ? spellings(t) : `(?<!${W})${spellings(t)}(?!${W})`);
  const re = new RegExp(`(${byLength.map(pat).join("|")})`, "giu");
  const backRe = new RegExp(`\\[REDACTED_\\d+\\]`, "g");
  return {
    // a match whose lowercase is not the term's (the long s of "Weiſs") still goes
    redact: (text) => text.replace(re, (m) => placeholder.get(canon(m)) ?? "[REDACTED_0]"),
    restore: (text) => text.replace(backRe, (m) => back.get(m) ?? m),
    count: (text) => (text.match(re) ?? []).length,
    hasPlaceholder,
  };
}
