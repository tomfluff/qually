// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Once "I cannot separate them" has merged the pair, the dialog must not go on
// showing the folded names with "0 excerpts": it reads as lost work.
import { expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useStore } from "./state/store";
import { TellApartModal } from "./components/TellApartModal";

const show = (...book: string[]) => showDefs(Object.fromEntries(book.map((c) => [c, ""])));
const showDefs = (defs: Record<string, string>) => {
  // React's server renderer reads Zustand's initial snapshot.
  const state = useStore.getInitialState();
  const previous = { ...state };
  vi.stubGlobal("HTMLElement", class {});
  Object.assign(state, { codebook: Object.fromEntries(Object.entries(defs).map(([c, def]) => [c, { color: "#111", def }])) });
  try { return renderToStaticMarkup(createElement(TellApartModal, { codes: ["a", "b"], onClose: () => {} })); }
  finally { Object.assign(state, previous); vi.unstubAllGlobals(); }
};

it("shows the two sides only while there are two codes", () => {
  expect(show("a", "b")).toContain("Nothing accepted under this code yet");
  expect(show("b")).not.toContain("0 excerpts");
  expect(show("merged")).not.toContain("0 excerpts");
});

it("says before the press that keeping both replaces a definition, and only when one exists", () => {
  expect(show("a", "b")).not.toContain("Keeping both replaces");
  expect(showDefs({ a: "", b: "Mine." })).toContain("Keeping both replaces the definition “b” has now with your sentence.");
  expect(showDefs({ a: "Mine.", b: "Mine too." })).toContain("Keeping both replaces the definitions both codes have now with your sentence.");
});
