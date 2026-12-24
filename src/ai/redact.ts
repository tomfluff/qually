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
// Scripts written without spaces between words (Hangul: its particles attach).
const UNSPACED = "[\\p{scx=Han}\\p{scx=Hira}\\p{scx=Kana}\\p{scx=Hang}\\p{scx=Thai}\\p{scx=Laoo}\\p{scx=Khmr}\\p{scx=Mymr}]";
// (a letter: Unicode also lists the tilde of a decomposed "João" as Thai)
const NOSPACE = new RegExp(`(?=\\p{L})${UNSPACED}`, "u");
const JA = "[\\p{scx=Han}\\p{scx=Hira}\\p{scx=Kana}]";
// One name, however it was typed. These look the same on screen, or are the
// same name to anyone reading, so a miss would be silent: accents composed or
// not (macOS file names are not), a straight, curled or opening apostrophe, any
// hyphen, full-width letters, any run of spaces, and the space between a
// Japanese or Korean family and given name, there or not.
const APOS = "'‘’ʼ`´′", HYPH = "-‐‑–";
// Half-width katakana (old systems, some phone keyboards): "ｹﾝ" is "ケン", and
// "ｶﾞ" is the one letter "ガ". Unicode's own table, read backwards.
const HALF = new Map<string, string>();
for (let c = 0xff61; c <= 0xff9f; c++) {
  const h = String.fromCharCode(c);
  HALF.set(h.normalize("NFKC"), h);
  for (const v of "ﾞﾟ") if ((h + v).normalize("NFKC").length === 1) HALF.set((h + v).normalize("NFKC"), h + v);
}
// Characters that take no room on screen (a soft hyphen from a PDF, a zero-width
// space from a web page): inside a name they would hide it from the match.
const UNSEEN = "[\\u00AD\\u200B-\\u200D\\u2060\\uFEFF]*";
const narrow = (s: string) => s.replace(/[\uFF61-\uFF9F]+/g, (m) => m.normalize("NFKC"))
  .replace(/[！-～]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
  .replace(new RegExp(`[${APOS}]`, "g"), "'").replace(/[‐‑–]/g, "-");
const canon = (s: string) => narrow(s.normalize("NFC")).toLowerCase()
  .replace(new RegExp(`(?<=${UNSPACED})\\s+(?=${UNSPACED})`, "gu"), "").replace(/\s+/g, " ");
// a hyphenated name is also written with a space ("Anne Marie"), and the dot in
// a Japanese rendering of a foreign name with a space or nothing
const letter = (c: string) => c === "'" ? `[${APOS}＇]` : c === "-" ? `(?:[${HYPH}－]|\\s+)`
  : c === "・" ? "(?:[・･·]|\\s*)" : HALF.has(c) ? `(?:${c}|${HALF.get(c)})`
  : /[!-~]/.test(c) ? `[${esc(c)}${String.fromCharCode(c.charCodeAt(0) + 0xfee0)}]` : esc(c);
// a Vietnamese keyboard composes the letter and types its tone apart
const TONE = /[\u0300\u0301\u0303\u0309\u0323]/g;
const toned = (t: string) => t.normalize("NFD").replace(/(\P{M})(\p{M}+)/gu,
  (_, b: string, m: string) => (b + m.replace(TONE, "")).normalize("NFC") + (m.match(TONE) ?? []).join(""));
const spellings = (t: string) => `(?:${[...new Set([t.normalize("NFC"), t.normalize("NFD"), toned(t)])]
  .map((f) => narrow(f).replace(new RegExp(`(?<=${UNSPACED})\\s+(?=${UNSPACED})|(?<=${JA})(?=${JA})`, "gu"), "\u0000")
    .replace(/\s+/g, " ")
    .replace(/[^]/gu, (c) => (c === "\u0000" ? "\\s*" : c === " " ? "\\s+" : letter(c) + UNSEEN))).join("|")})`;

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
  const size = (t: string) => canon(t).normalize("NFD").length; // however it was typed
  const byLength = [...list].sort((a, b) => size(b) - size(a));
  // NOT \b: JS \b only knows [A-Za-z0-9_], so a term starting or ending in a
  // non-ASCII letter (José, Łukasz, 田中) never matched and the real name went to
  // the API unredacted. Unicode lookarounds are the word boundary instead; terms
  // in scripts written without spaces (CJK) match bare — there is no boundary to
  // find, and over-redacting beats leaking.
  // The same letters end a spaced-script name too: "Kenさん" is Ken, and so is
  // the "_" of a file name ("P01_Maya"), so neither counts as part of a word.
  const W = `(?!${UNSPACED})[\\p{L}\\p{N}]`;
  // The bare terms go first: where both kinds match at one place, the bare one
  // ("Kenさん") is the longer. One boundary around the rest, not one each, so a
  // long list stays quick.
  const bare = byLength.filter((t) => NOSPACE.test(t)).map(spellings);
  const words = byLength.filter((t) => !NOSPACE.test(t)).map(spellings);
  const re = new RegExp([...bare, ...(words.length ? [`(?<!${W})(?:${words.join("|")})(?!${W})`] : [])].join("|"), "giu");
  const backRe = new RegExp(`\\[REDACTED_\\d+\\]`, "g");
  // A spelling the quick lookup does not know (a space for the hyphen, a hidden
  // character inside): ask each name in turn, so it still gets its own number.
  const slow = (m: string) => {
    const i = list.findIndex((t) => new RegExp(`^${spellings(t)}$`, "iu").test(m));
    return i < 0 ? "[REDACTED_0]" : placeholder.get(canon(list[i])) ?? "[REDACTED_0]";
  };
  return {
    // a match whose lowercase is not the term's (the long s of "Weiſs") still goes
    redact: (text) => text.replace(re, (m) => placeholder.get(canon(m)) ?? slow(m)),
    restore: (text) => text.replace(backRe, (m) => back.get(m) ?? m),
    count: (text) => (text.match(re) ?? []).length,
    hasPlaceholder,
  };
}
