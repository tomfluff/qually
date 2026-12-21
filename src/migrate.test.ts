// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Persisted-state migration: a state written by an OLDER build (fields missing,
// minimap width under the new floor) must rehydrate into today's shape.
import { beforeAll, test, expect } from "vitest";

let useStore: typeof import("./state/store").useStore;
const mem: Record<string, string> = {};

beforeAll(async () => {
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => (k in mem ? mem[k] : null),
    setItem: (k: string, v: string) => { mem[k] = v; },
    removeItem: (k: string) => { delete mem[k]; },
    clear: () => { for (const k in mem) delete mem[k]; },
    key: () => null, length: 0,
  } as Storage;
  // an old persisted state: minimapWidth 44 (old bounds), none of the new ui fields
  mem["coding-app-state"] = JSON.stringify({
    version: 0,
    state: {
      transcripts: {}, segments: [], codebook: {}, extSegRows: [],
      tabs: [], active: "browse",
      hotbar: { mode: "auto", pinned: [] }, video: {},
      ui: {
        fontSize: 16, sidebarFontSize: 13, dark: false, zen: false,
        sidebarWidth: 250, browseLeftWidth: 264, palettePos: "auto", helpSeen: true,
        mergeLines: false, showLineNumbers: false, accent: "violet",
        speakerNames: "full", warnCorner: "right", warnSize: "sm", laneWidth: "md",
        minimapWidth: 44, minimapDetail: "detailed", showNotices: true,
        codeSort: "recency", // a value no build ever wrote — must normalize, not crash
        sectionFocus: "results",
        blindVerdict: true,
        speakerFocusMode: "collapse",
      },
      ai: { model: "gpt-5", redactTerms: [] },
      // loaded from a hand-edited file before the loader repaired these
      aiFlags: { "P01:1": { hash: "h", spans: [{ quote: "q", reason: "r", lens: "evaluation", model: {} }] } },
      aiLog: [null, { at: 5, task: "find", model: "m", pid: "P01" }],
      mergeProposals: [{ from: "a", into: "b", rationale: "", tier: "duplicate" }, { from: "b", into: "a", rationale: "", tier: "duplicate" }],
      ledger: [{ at: "2026-12-01", kind: "rename", codes: [], why: "", source: "you" }],
    },
  });
  ({ useStore } = await import("./state/store"));
});

test("old persisted state rehydrates into today's shape", () => {
  const ui = useStore.getState().ui;
  expect(ui.minimapWidth).toBe(64);        // 44 pulled up to the new floor
  expect(ui.hiddenLenses).toEqual([]);     // fields added after that state was written
  expect(ui.scrollSpeed).toBe(1);
  expect(ui.loopEdit).toBe(true);
  expect(ui.loopSpeed).toBe(0.75);
  expect(ui.speakerFocus).toEqual({});  // pre-per-transcript scalar resets to everyone
  expect(ui.focusDim).toBe(true);
  expect(ui.focusCollapse).toBe(true); // legacy mode is consumed before stale keys are pruned
  expect(ui.speakerColors).toEqual({});
  expect(ui.codeSort).toBe("name");     // bogus persisted value normalized, not crashed on
  expect(ui.eventSort).toBe("type");    // same guard family, previously unasserted
  expect(ui).not.toHaveProperty("sectionFocus");
  expect(ui).not.toHaveProperty("blindVerdict");
  expect(ui).not.toHaveProperty("speakerFocusMode");
  expect(useStore.getState().ai.lenses).toEqual(["transcription"]);

  useStore.getState().setUi({ fontSize: 17 });
  const savedUi = JSON.parse(mem["coding-app-state"]).state.ui;
  expect(savedUi).not.toHaveProperty("sectionFocus");
  expect(savedUi).not.toHaveProperty("blindVerdict");
  expect(savedUi).not.toHaveProperty("speakerFocusMode");
});

test("a workspace saved with a malformed AI log or mark comes back readable", () => {
  const s = useStore.getState();
  expect(s.aiLog).toHaveLength(1);
  expect(s.aiLog[0].at).toBe("");
  expect(s.aiFlags["P01:1"].spans[0]).not.toHaveProperty("model");
  expect(s.mergeProposals.map((m) => m.from)).toEqual(["a"]);
  expect(s.ledger).toEqual([]);
});
