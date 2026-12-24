// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// The Contextualize price may overstate, never understate (AI-ASSIST.md): it is
// priced on how many substitutions the lines could hold. Japanese has no spaces,
// so counted by words a whole line was one.
import { expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useStore } from "./state/store";
import { ContextualizeModal } from "./components/ContextualizeModal";

const priceOf = (text: string) => {
  // React's server renderer reads Zustand's initial snapshot.
  const state = useStore.getInitialState();
  const previous = { ...state };
  vi.stubGlobal("HTMLElement", class {});
  Object.assign(state, {
    transcripts: { P01: { lines: Array.from({ length: 10 }, (_, i) => ({ id: i + 1, speaker: "P", ts: "", text })) } },
    substBrief: { "": "Write [表] or [グラフ]." },
  });
  try {
    const html = renderToStaticMarkup(createElement(ContextualizeModal, { pid: "P01", onClose: () => {} }));
    return Number(html.match(/<b>\$([\d.]+)<\/b>/)?.[1]);
  } finally { Object.assign(state, previous); vi.unstubAllGlobals(); }
};

it("prices a Japanese line by its characters, not as one word", () => {
  // 10 lines of 12 characters, 30 output tokens each at $6 per million
  expect(priceOf("それは最初のほうが良かった")).toBeGreaterThan(10 * 12 * 30 * 6 / 1e6);
});
