// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// What the Ground codes gate offers and sends.
import { expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useStore } from "./state/store";
import { GroundModal } from "./components/GroundModal";

const gate = (initial?: string[], status = "accepted") => {
  // React's server renderer reads Zustand's initial snapshot.
  const state = useStore.getInitialState();
  const previous = { ...state };
  vi.stubGlobal("HTMLElement", class {});
  Object.assign(state, {
    transcripts: { P01: { lines: [{ id: 1, speaker: "P", ts: "", text: "kept words" }, { id: 2, speaker: "P", ts: "", text: "shelved words" }] } },
    codebook: { live: { color: "#111", def: "" }, shelved: { color: "#222", def: "", parked: true } },
    segments: [
      { sid: 1, pid: "P01", start: 1, end: 1, code: "live", status },
      { sid: 2, pid: "P01", start: 2, end: 2, code: "shelved", status },
    ],
  });
  try { return renderToStaticMarkup(createElement(GroundModal, { initial, onClose: () => {} })); }
  finally { Object.assign(state, previous); vi.unstubAllGlobals(); }
};

it("leaves a set-aside code out unless you ticked it in the Codebook", () => {
  const all = gate();
  expect(all).toContain("This sends 1 coded excerpt from");
  expect(all).toContain("kept words");
  expect(all).not.toContain("shelved");
  const asked = gate(["shelved"]);
  expect(asked).toContain("shelved words");
  expect(asked).toContain("set aside");
  expect(asked).not.toContain("kept words");
});

it("with nothing accepted yet, does not ask you to pick from a list that is not there", () => {
  const none = gate(undefined, "candidate");
  expect(none).not.toContain("Which codes");
  expect(none).not.toContain("Pick at least one code");
  expect(none).toContain("no accepted excerpts to ground");
});
