// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// A codebook run is one request with no window to fall back to. AI-ASSIST.md
// says every run is bounded before it is consented to; these five were not.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useStore } from "./state/store";
import { CODEBOOK_TOKEN_CAP } from "./ai/pack";
import { DescribeModal } from "./components/DescribeModal";
import { MergeModal } from "./components/MergeModal";
import { GroupModal } from "./components/GroupModal";
import { ReconcileModal } from "./components/ReconcileModal";
import { SimilarModal } from "./components/SimilarModal";
import { MapAiGate } from "./components/AiModal";

const state = useStore.getInitialState();
const previous = { ...state };
const names = ["a", "b", "c", "d"];
/** four codes, one excerpt each, of `tokens` estimated tokens in all (4 chars a token) */
const book = (tokens: number) => Object.assign(state, {
  transcripts: { P01: { lines: names.map((_, i) => ({ id: i + 1, speaker: "P", ts: "", text: "word ".repeat(tokens / 5) })) } },
  codebook: Object.fromEntries(names.map((c) => [c, { color: "#111", def: "" }])),
  segments: names.map((code, i) => ({ sid: i, pid: "P01", start: i + 1, end: i + 1, code, status: "accepted", notes: "" })),
});
beforeEach(() => { vi.stubGlobal("HTMLElement", class {}); });
afterEach(() => { Object.assign(state, previous); vi.unstubAllGlobals(); });
const text = <P extends object>(gate: ComponentType<P>, props: P) =>
  renderToStaticMarkup(createElement(gate, props)).replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
const onClose = () => {};
const gates: [string, () => string][] = [
  ["Draft definitions", () => text(DescribeModal, { onClose })],
  ["Find duplicates", () => text(MergeModal, { onClose })],
  ["Group into themes", () => text(GroupModal, { onGroups: () => {}, onReconcileInstead: () => {}, onClose })],
  ["Sort into areas", () => text(GroupModal, { transient: true, onGroups: () => {}, onReconcileInstead: () => {}, onClose })],
  ["Consolidate", () => text(ReconcileModal, { groups: [], initialScope: "all", selected: [], onPlan: () => {}, onClose })],
  ["Consolidate for chosen codes", () => text(ReconcileModal, { groups: [], initialScope: { focus: ["a"] }, selected: ["a"], onPlan: () => {}, onClose })],
];

it("so do Find similar codes and the map's confirms", () => {
  const limit = `the limit is ${CODEBOOK_TOKEN_CAP / 1000}k`;
  const similar = (chars: number) => text(SimilarModal, { focus: { name: "a", def: "", excerpts: ["x".repeat(chars)] },
    book: [{ name: "b", def: "" }], onMatches: () => {}, onClose });
  const map = (inTok: number) => text(MapAiGate, { textId: "t", title: "Where does this belong", sends: "2 codes", inTok, outTok: 1,
    redactions: 0, payload: () => "", names: [], outcome: "", busy: false, onSend: () => {}, onCancel: () => {} });
  expect(similar(4 * (CODEBOOK_TOKEN_CAP - 20_000))).not.toContain(limit);
  expect(similar(4 * (CODEBOOK_TOKEN_CAP + 1_000))).toContain(limit);
  expect(map(CODEBOOK_TOKEN_CAP)).not.toContain(limit);
  expect(map(CODEBOOK_TOKEN_CAP + 1)).toContain(limit);
});

it.each(gates)("%s refuses a request over the ceiling, and says so before Send", (_name, gate) => {
  const limit = `the limit is ${CODEBOOK_TOKEN_CAP / 1000}k`;
  book(CODEBOOK_TOKEN_CAP - 20_000);
  expect(gate()).not.toContain(limit);
  book(CODEBOOK_TOKEN_CAP + 4_000);
  expect(gate()).toContain(limit);
});
