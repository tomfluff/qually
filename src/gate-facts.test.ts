// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// What a consent gate has to say before Send: what this run takes the place of,
// and what leaves the device. A researcher decides on these words.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { useStore } from "./state/store";
import { hashLine, SUBST_LENS } from "./ai/flag";
import { AiCheckModal } from "./components/AiCheckModal";
import { MapAiGate } from "./components/AiModal";
import { ContextualizeModal } from "./components/ContextualizeModal";
import { DescribeModal } from "./components/DescribeModal";
import { FindModal } from "./components/FindModal";
import { GroundModal } from "./components/GroundModal";
import { SectionsModal } from "./components/SectionsModal";
import { SummarizeModal } from "./components/SummarizeModal";
import { ReconcileModal, proposalsGone } from "./components/ReconcileModal";

// React's server renderer reads Zustand's initial snapshot.
const state = useStore.getInitialState();
const previous = { ...state };
const lines = ["I liked it", "Which one?", "that one"].map((text, i) =>
  ({ id: i + 1, speaker: i === 1 ? "R" : "P", ts: "", text }));
const names = ["a", "b", "c", "d"];
beforeEach(() => {
  vi.stubGlobal("HTMLElement", class {});
  Object.assign(state, {
    transcripts: { P01: { lines } },
    codebook: Object.fromEntries(names.map((c) => [c, { color: "#111", def: "" }])),
    segments: names.map((code, sid) => ({ sid, pid: "P01", start: 1, end: 1, code, status: "accepted", notes: "" })),
    substBrief: { "": "Write [Beacon]." },
  });
});
afterEach(() => { Object.assign(state, previous); vi.unstubAllGlobals(); });
const text = <P extends object>(gate: ComponentType<P>, props: P) =>
  renderToStaticMarkup(createElement(gate, props)).replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
const onClose = () => {};

describe("with no redaction terms, every gate says no names are hidden", () => {
  const WARN = "No names are hidden: your redaction list in Settings → AI is empty.";
  const map = () => text(MapAiGate, { textId: "t", title: "Name this area", sends: "2 codes", inTok: 1, outTok: 1,
    redactions: 0, payload: () => "", names: [], outcome: "", busy: false, onSend: () => {}, onCancel: () => {} });
  const terms = (redactTerms: string[]) => Object.assign(state, { ai: { ...previous.ai, redactTerms } });

  it("in a full gate and in the map's confirms, until a term is listed", () => {
    for (const gate of [() => text(AiCheckModal, { pid: "P01", onClose }), () => text(ContextualizeModal, { pid: "P01", onClose }),
      () => text(DescribeModal, { onClose }), map]) {
      terms([]); expect(gate()).toContain(WARN);
      terms([" , "]); expect(gate()).toContain(WARN); // a list with no name in it
      terms(["Ann"]); expect(gate()).not.toContain(WARN);
    }
  });
});

describe("a gate names everything that leaves", () => {
  const section = (status: string) => ({ pid: "P01", start: 1, end: 2, dim: "phase", value: "task 1", status });

  it("Find sections: the brief, and the sections already decided", () => {
    Object.assign(state, { studyBrief: { "": "- phase: task 1" }, stretches: [section("accepted"), section("rejected"), section("candidate")] });
    expect(text(SectionsModal, { pid: "P01", onClose }))
      .toContain("This sends all 3 lines of “P01”, its 2 sections already marked or rejected and your study brief in one request.");
  });

  it("Contextualize: the notes, and only the marked sections", () => {
    Object.assign(state, { stretches: [section("accepted"), section("rejected"), section("candidate")] });
    expect(text(ContextualizeModal, { pid: "P01", onClose }))
      .toContain("This sends 3 lines of “P01”, its 1 marked section and your notes on the conditions in one request.");
  });

  it("Ground codes and Summarize: code names go with the excerpts", () => {
    expect(text(GroundModal, { onClose })).toContain("This sends 4 coded excerpts from P01, with their code names and definitions.");
    expect(text(SummarizeModal, { pid: "P01", onClose })).toContain("This sends from “P01”: 4 coded excerpts with their code names.");
  });

  it("Find passages: the codes and their examples ride every request", () => {
    expect(text(FindModal, { initialCodes: ["a"], onClose }))
      .toContain("This sends 3 lines from 1 transcript, and with every request 1 code with its definition and up to 2 example excerpts.");
  });
});

describe("a gate says which undecided work its answer replaces", () => {
  const mark = (i: number) => [`P01:${lines[i].id}`, { hash: hashLine(lines[i].text), lenses: [SUBST_LENS],
    spans: [{ quote: lines[i].text, lens: SUBST_LENS, fix: "[Beacon]", reason: "" }] }];

  it("Contextualize counts the substitutions waiting on the lines it may rewrite", () => {
    expect(text(ContextualizeModal, { pid: "P01", onClose })).not.toContain("Replaces");
    // line 2 is the interviewer's: sent as context, so its mark stays
    Object.assign(state, { aiFlags: Object.fromEntries([mark(0), mark(1), mark(2)]) });
    expect(text(ContextualizeModal, { pid: "P01", onClose })).toContain("Replaces 2 waiting substitutions, even if it finds none.");
  });

  it("Consolidate counts the whole plan, or what waits for the chosen codes", () => {
    const gate = (initialScope: "all" | { focus: string[] }) => text(ReconcileModal,
      { groups: [], initialScope, selected: [], onPlan: () => {}, onClose });
    expect(gate("all")).not.toContain("Replaces");
    Object.assign(state, {
      codeClusters: [{ cid: 1, survivor: "a", codes: ["a", "b"], rationale: "" }],
      codePlan: [{ code: "c", action: "rename", newName: "x", rationale: "" }],
    });
    expect(gate("all")).toContain("Replaces 2 waiting proposals, unless it finds none.");
    expect(gate({ focus: ["a"] })).toContain("Replaces 1 waiting proposal for these codes, and any other it overlaps.");
    expect(gate({ focus: ["d"] })).not.toContain("Replaces");
  });

  it("Draft definitions counts the drafts still waiting", () => {
    expect(text(DescribeModal, { onClose })).not.toContain("New drafts replace");
    const draft = { text: "t", prev: "", model: "m", modelName: "M", at: "", status: "waiting" };
    Object.assign(state.codebook.a, { defDraft: draft });
    Object.assign(state.codebook.b, { defDraft: { ...draft, status: "rejected" } });
    expect(text(DescribeModal, { onClose })).toContain("New drafts replace the 1 still waiting for these codes.");
  });

  it("counts what a landing took off the map, not what it carried through", () => {
    const kept = { code: "c", action: "rename" as const, newName: "x", rationale: "" };
    const cluster = (cid: number) => ({ cid, survivor: "a", codes: ["a", "b"], rationale: "" });
    expect(proposalsGone({ codeClusters: [cluster(1), cluster(2)], codePlan: [kept, { ...kept }] },
      { codeClusters: [cluster(2), cluster(3)], codePlan: [kept] })).toBe(2);
  });
});
