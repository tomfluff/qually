// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// The Consolidate gate counts what leaves, not only the codes it asks about.
import { expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useStore } from "./state/store";
import { ReconcileModal } from "./components/ReconcileModal";

it("counts the context codes among the codes sent", () => {
  // React's server renderer reads Zustand's initial snapshot.
  const state = useStore.getInitialState();
  const previous = { ...state };
  vi.stubGlobal("HTMLElement", class {});
  Object.assign(state, { codebook: Object.fromEntries(["a", "b", "c"].map((c) => [c, { color: "#111", def: "d" }])) });
  try {
    const html = renderToStaticMarkup(createElement(ReconcileModal,
      { groups: [], initialScope: { focus: ["a"] }, selected: ["a"], onPlan: () => {}, onClose: () => {} }));
    expect(html).toContain("Sends your whole codebook");
    // one focus code, in the singular: the count of picked codes is part of what the gate says
    expect(html).toMatch(/excerpts for (<!-- -->)?the code(<!-- -->)? you picked/);
    expect(html).toContain("<span>codes <b>3</b></span>");
  } finally { Object.assign(state, previous); vi.unstubAllGlobals(); }
});
