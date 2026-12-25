// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// RFC4180-ish CSV parse/serialize. Parity with Python's csv module and the
// v1 vanilla app. parse(serialize(x)) round-trips hostile content
// (commas, quotes, newlines). Header cells are trimmed; data cells are not.
//
// Formula injection: Excel runs a cell that starts with = + - @ (or a tab or
// CR) as a formula, and an AI rationale or a quote can start that way. toCSV
// puts a ' before such a cell, and before one that already starts with ', so
// parseCSV can take exactly one back off: a cell that is ' followed by one of
// those characters lost its first character, any other cell is read as is.
// A plain number (-3.5, a negative offset) is left alone; Excel reads it as a
// number, not a formula. The project file (JSON) never goes through here.
const RISKY = /^['=+\-@\t\r]/;
const PLAIN_NUMBER = /^[+-]?\d+(\.\d+)?$/;
const unguard = (s: string) => (s[0] === "'" && RISKY.test(s.slice(1)) ? s.slice(1) : s);

export function parseCSV(text: string): Record<string, string>[] {
  // Excel's separator hint, `sep=,` on a first line of its own, is not a row:
  // Excel hides it, so the rows named in a refusal count from the header too.
  // (One that names another separator leaves a header the check below refuses.)
  text = text.replace(/^\uFEFF?sep=.(\r\n|\r|\n|$)/i, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let q = false;
  let cellQuoted = false; // this cell already had its quoted part
  let broken = false; // ...and that part ran over a line break
  let quoted = false; // row had a quoted field: a lone "" is a value, not a blank line
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else q = false;
      } else { field += c; if (c === "\n" || c === "\r") broken = true; }
    // Only at the start of a cell, as Python's csv reads it: a hand-made file's
    // unquoted `the 5" screen` opened a quote there and took every line up to the
    // next quote mark into that one cell. (Spaces before the quote are allowed:
    // `1, "a, b"` is how people type it.)
    } else if (c === '"' && !cellQuoted && !field.trim()) { q = true; quoted = true; cellQuoted = true; broken = false; }
    else if (c === ",") { row.push(field); field = ""; cellQuoted = false; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.length > 1 || row[0] !== "" || quoted) rows.push(row.map(unguard));
      row = []; quoted = false; cellQuoted = false;
    } else {
      // Words after the closing quote of a cell that ran on to another row: that
      // quote opened a later cell (`" tall`), and the rows between are in this one
      if (cellQuoted && broken && c.trim())
        throw new Error(`the quoted text that starts on row ${rows.length + 1} runs into later rows: a cell with a quote mark in it must be in double quotes, with that mark doubled`);
      field += c;
    }
  }
  // Everything after that quote went into one cell: refuse it, never import it.
  // (Blank lines are not counted, as in the row numbers of every other refusal.)
  if (q) throw new Error(`the quoted text that starts on row ${rows.length + 1} is never closed, so the file may be cut off`);
  if (field !== "" || row.length || quoted) { row.push(field); rows.push(row.map(unguard)); }
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim());
  // A header in one piece with these in it was split by something other than a
  // comma. Said before the row check below, which would blame a comma in the text.
  const other = head.length === 1 && (head[0].includes(";") ? "semicolons" : head[0].includes("\t") && "tabs");
  if (other) throw new Error(`its columns are separated by ${other}, not commas. Save it again as a comma-separated CSV`);
  // Text past the last column has nowhere to go: it is a comma in an unquoted
  // cell, and dropping it would cut a line of speech short without a word.
  const long = rows.findIndex((r) => r.slice(head.length).some((x) => x.trim()));
  if (long > 0) throw new Error(`row ${long + 1} has more cells than the header. Put text that has a comma in double quotes`);
  // One name holds one value, so of two columns with the same name only the
  // later was kept. Where they say the same in every row nothing is lost;
  // where they differ, which one is meant is not ours to guess.
  head.forEach((h, i) => {
    const first = head.indexOf(h);
    if (!h || first === i) return;
    const at = rows.findIndex((r, n) => n > 0 && (r[first] ?? "") !== (r[i] ?? ""));
    if (at > 0) throw new Error(`two columns are named “${h}”, and they differ in row ${at + 1}: rename or remove one of them`);
  });
  return rows.slice(1).map((r) =>
    Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""]))
  );
}

export function toCSV(rows: Record<string, unknown>[], fields: string[]): string {
  const q = (v: unknown) => {
    let s = String(v ?? "");
    if (RISKY.test(s) && !PLAIN_NUMBER.test(s)) s = "'" + s;
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return (
    [fields.map(q).join(",")]
      .concat(rows.map((r) => {
        const line = fields.map((f) => q(r[f])).join(",");
        return line === "" ? '""' : line; // a single-column empty row must survive parse
      }))
      .join("\r\n") + "\r\n"
  );
}
