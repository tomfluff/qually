// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Round-2 UI guards that live in markup and CSS text, read the way a11y.test.ts
// reads them: the behaviour is a string or a rule, so the test is too.
import { test, expect } from "vitest";
import { readFileSync } from "node:fs";

const src = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
// comments may keep the old name for history; what is SHOWN or SPOKEN may not
const strings = (p: string) => src(p).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

test("the queue of codes with few excerpts is never called “the thin tail” on screen", () => {
  for (const f of ["./components/Tabs.tsx", "./components/AssistView.tsx", "./components/TailQueue.tsx", "./components/CodeMapView.tsx"]) {
    expect(strings(f), f).not.toMatch(/thin tail/i);
  }
  expect(src("./components/Tabs.tsx")).toContain('label: "Codes with few excerpts"');
  expect(src("./components/CodeMapView.tsx")).toContain("Review codes with few excerpts");
});

// N6/N7: the Assist rails' rows are one line, and their AI button sits on that
// line and grows with the panel text, rather than a 20px box that sat high.
test("an Assist rail row is one line, and its AI button is sized from the text", () => {
  const css = src("./styles/browse.css");
  expect(css).toMatch(/\.nLens \.rowRun \{[^}]*height:1lh/);
  expect(css).toMatch(/\.nLens \.rowRun svg \{ width:1em; height:1em; \}/);
  expect(css).toMatch(/\.nLens \.cnt \{ line-height:1lh; \}/);
  expect(css).not.toMatch(/\.nLens \.cnt \{ align-self:center/);
  // Contextualize's last-read date is in the row's title and the button's name, not a second line
  const assist = src("./components/AssistView.tsx");
  expect(assist).not.toContain('className="nWhen"');
  expect(assist).toMatch(/aria-label=\{`Contextualize \$\{p\}, with OpenAI · \$\{last\(p\) \? `last read/);
});
