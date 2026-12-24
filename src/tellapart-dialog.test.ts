// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Once "I cannot separate them" has merged the pair, the dialog must not go on
// showing the folded names with "0 excerpts": it reads as lost work.
import { expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useStore } from "./state/store";
import { TellApartModal } from "./components/TellApartModal";

const show = (...book: string[]) => {
  // React's server renderer reads Zustand's initial snapshot.
  const state = useStore.getInitialState();
  const previous = { ...state };
  vi.stubGlobal("HTMLElement", class {});
  Object.assign(state, { codebook: Object.fromEntries(book.map((c) => [c, { color: "#111", def: "" }])) });
  try { return renderToStaticMarkup(createElement(TellApartModal, { codes: ["a", "b"], onClose: () => {} })); }
  finally { Object.assign(state, previous); vi.unstubAllGlobals(); }
};

it("shows the two sides only while there are two codes", () => {
  expect(show("a", "b")).toContain("Nothing accepted under this code yet");
  expect(show("b")).not.toContain("0 excerpts");
  expect(show("merged")).not.toContain("0 excerpts");
});
