// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// The app shell: what has to hold when tabs, views and projects change under it.
// Browser-only behaviour is pinned to the source line that carries it (the test
// environment has no DOM); each was proven in a real browser first.
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";

const src = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");

test("a reading position is only recorded once the top headroom has its real height", () => {
  // opening another project recorded virtua's 40px estimate as "in the headroom",
  // and the transcript then opened on a blank screen
  expect(src("./components/TranscriptView.tsx"))
    .toMatch(/positioned\.has\(active\) && !positioning\.current && Math\.abs\(v\.getItemOffset\(1\) - \(pad \?\? 0\)\) < 2/);
});

test("a coder name typed in Settings signs the work however the dialog closes", () => {
  // Escape unmounts the field and React fires no blur then: the name showed as
  // set while every coding stayed "(default)"
  const s = src("./components/SettingsButton.tsx");
  expect(s).toMatch(/nameEdited\.current = true; setUi\(\{ coderName/);
  expect(s).toMatch(/if \(!open && nameEdited\.current\) \{ nameEdited\.current = false; claimUnattributed\(\); \}/);
});

test("menus opened at the pointer measure themselves to stay inside the window", () => {
  // a guessed width put them off the right or bottom edge at larger panel text
  for (const f of ["Tabs", "BrowseView", "EventList"]) {
    const s = src(`./components/${f}.tsx`);
    // every one of them, not just the first
    const guessed = s.match(/left: Math\.min\(x, window\.innerWidth/g)!.length;
    expect(s.match(/useClampToViewport\(ref, \[x, y, fs/g)).toHaveLength(guessed);
  }
});

test("the tab strip contains its icon-only labels, so the page never scrolls sideways", () => {
  expect(src("./styles/tabs.css")).toMatch(/#tabs \{[^}]*position:relative/);
});

test("Help names the Settings tab that holds code patterns", () => {
  const tabs = /const TABS = \[([^\]]+)\]/.exec(src("./components/SettingsButton.tsx"))![1];
  const named = /Settings → (\w+) → <i>Code patterns/.exec(src("./components/AboutButton.tsx"))![1];
  expect(tabs).toContain(`"${named}"`);
});

test("a stamp in Notes goes through the field, so Ctrl+Z can take it back", () => {
  expect(src("./components/NotesView.tsx")).toMatch(/if \(document\.execCommand\("insertText", false, ins\)\) return;/);
});

test("the video offset keeps what is being typed, so a negative one can be typed", () => {
  const v = src("./components/VideoDock.tsx");
  expect(v).toMatch(/value=\{draft \?\? value\}/);
  expect(v).toMatch(/onChange=\{\(e\) => \{ setDraft\(e\.target\.value\); onChange\(\+e\.target\.value \|\| 0\); \}\}/);
});

test("a file the browser can't play is named instead of leaving a dead player", () => {
  const v = src("./components/VideoDock.tsx");
  expect(v).toMatch(/<video[^>]*?[\s\S]{0,400}onError=\{onMediaError\}/);
  expect(v).toMatch(/This browser can't play/);
});

test("a definition half written is still there after switching tab or code", () => {
  // it lived in the editor's own state, and both unmount the editor: the typed
  // text was gone without a word
  const s = src("./components/CodeDef.tsx");
  expect(s).toMatch(/useState\(autoEdit \|\| drafts\.has\(code\)\)/);
  expect(s).toMatch(/initial=\{drafts\.get\(code\) \?\? entry\.def\}/);
  expect(s).toMatch(/onProjectSwap\(\(\) => drafts\.clear\(\)\)/); // names repeat across projects
  expect(s).toMatch(/const stop = \(\) => \{ drafts\.delete\(code\);/); // saved or cancelled: gone
});

test("words in Help don't run into the code or bold text beside them", () => {
  // JSX drops a line break next to a tag: "a merged\n<code>coded-segments.csv" read
  // "mergedcoded-segments.csv"
  const s = src("./components/AboutButton.tsx");
  expect(s).not.toMatch(/[\w,;:]\n\s*<(b|code|i|em|kbd)>(?!\s)/);
  expect(s).not.toMatch(/<\/(b|code|i|em|kbd)>\n\s*[\w(]/);
});

test("the Welcome import button keeps its icon and words on one line", () => {
  expect(src("./components/Welcome.tsx")).toMatch(/className="btn primary iconlabel welcome-import"/);
});

test("creating a code with no lines selected is an undo step of its own", () => {
  // Ctrl+Z after it took back the coding made before it, and the code with it
  expect(src("./components/CodeCombobox.tsx"))
    .toMatch(/if \(en\.type === "create" && !onPick && !hasSel\) pushUndo\(\);[^\n]*\n\s*const code = en\.type === "create" \? ensureCode/);
});

test("buttons in the Codebook and Notes bars follow the panel text size", () => {
  // .btn is a fixed 1rem: at large panel text "Options" stayed small, and at the
  // default size it was the biggest thing in its row and clipped the filter
  expect(src("./styles/browse.css")).toMatch(/\.cbFilterRow \.btn \{[^}]*font-size:inherit/);
  expect(src("./styles/notes.css")).toMatch(/\.notesBar \.btn \{[^}]*font-size:inherit/);
});

test("Summary times and layout names are never cut off at large text", () => {
  const css = src("./styles/summary.css");
  expect(css).toMatch(/\.sumSegHead \{[^}]*flex-wrap:wrap/);
  expect(css).toMatch(/\.sumSideLayout \.seg \{[^}]*flex:1 1 auto/);
});
