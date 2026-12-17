// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Wave 4 (review and record): merge proposals are study data (D3), a rejected
// pair is proposed by neither finder, and the bulk accepts (D8) are one undo
// step that re-checks what is still waiting.
import { describe, it, expect, beforeEach } from "vitest";
import { useStore } from "./state/store";
import { parseProject } from "./project";
import { pairKey } from "./sweep";

const book = (names: string[]) => Object.fromEntries(names.map((n) => [n, { color: "#4477aa", def: "", status: "candidate" }]));
const reset = () => {
  useStore.setState({
    transcripts: { P01: { lines: [
      { id: 1, ts: "0:00", speaker: "Interviewer", text: "what did you think" },
      { id: 2, ts: "0:01", speaker: "P", text: "the labels are tiny" },
      { id: 3, ts: "0:02", speaker: "P", text: "I zoomed in" },
    ] } },
    segments: [
      { sid: 1, pid: "P01", start: 2, end: 2, code: "small text", notes: "", proposedBy: "me", status: "accepted" },
      { sid: 2, pid: "P01", start: 2, end: 2, code: "tiny text", notes: "", proposedBy: "me", status: "accepted" },
      { sid: 3, pid: "P01", start: 3, end: 3, code: "zooming", notes: "", proposedBy: "AI: Luna", status: "candidate" },
      { sid: 4, pid: "P01", start: 1, end: 2, code: "small text", notes: "", proposedBy: "AI: Luna", status: "candidate" },
    ],
    codebook: book(["small text", "tiny text", "zooming"]),
    tabs: ["P01"], active: "P01", ledger: [], stretches: [], aiGrounds: {}, aiLog: [],
    codePlan: [], codeClusters: [], mergeProposals: [], undoStack: [], redoStack: [],
  });
};

describe("merge proposals (D3)", () => {
  beforeEach(reset);
  const pair = { from: "tiny text", into: "small text", rationale: "same thing", tier: "duplicate" as const, model: "gpt-5.6-luna" };

  it("are saved with the project and come back", () => {
    useStore.getState().setMergeProposals([pair]);
    const p = parseProject(useStore.getState().exportProject());
    expect(p.mergeProposals).toEqual([expect.objectContaining({ from: "tiny text", into: "small text", model: "gpt-5.6-luna" })]);
  });

  it("Reject is one undo step, and the pair is then refused by Consolidate", () => {
    const st = useStore.getState();
    st.setMergeProposals([pair]);
    st.rejectMergeProposal(pairKey("tiny text", "small text"));
    expect(useStore.getState().mergeProposals).toEqual([]);
    expect(useStore.getState().ledger.at(-1)).toMatchObject({ kind: "dismiss", source: "ai" });
    // Consolidate proposing the same pair: the member leaves, the cluster drops
    useStore.getState().applyReconcilePlan([{ survivor: "small text", codes: ["small text", "tiny text"], rationale: "" }], [], false);
    expect(useStore.getState().codeClusters).toEqual([]);
    // undo the Consolidate landing, then the Reject: the pair is proposable again
    useStore.getState().undo();
    useStore.getState().undo();
    expect(useStore.getState().mergeProposals).toHaveLength(1);
    useStore.getState().applyReconcilePlan([{ survivor: "small text", codes: ["small text", "tiny text"], rationale: "" }], [], false);
    expect(useStore.getState().codeClusters).toHaveLength(1);
  });

  it("Merge takes the proposal with it, in one undo step", () => {
    useStore.getState().setMergeProposals([pair]);
    useStore.getState().acceptMergeProposal(pairKey("tiny text", "small text"));
    expect(Object.keys(useStore.getState().codebook)).not.toContain("tiny text");
    expect(useStore.getState().mergeProposals).toEqual([]);
    useStore.getState().undo();
    expect(Object.keys(useStore.getState().codebook)).toContain("tiny text");
    expect(useStore.getState().mergeProposals).toHaveLength(1);
  });
});

describe("bulk accepts (D8)", () => {
  beforeEach(reset);

  it("accept a transcript's candidates as one undo step, skipping what is no longer waiting", () => {
    useStore.getState().setStatus(4, "rejected");
    const n = useStore.getState().acceptCandidates([3, 4]);
    expect(n).toBe(1);
    expect(useStore.getState().segments.find((s) => s.sid === 3)!.status).toBe("accepted");
    expect(useStore.getState().segments.find((s) => s.sid === 4)!.status).toBe("rejected");
    useStore.getState().undo();
    expect(useStore.getState().segments.find((s) => s.sid === 3)!.status).toBe("candidate");
  });

  it("accept drafted definitions as written, one row each, one undo step", () => {
    const cb = useStore.getState().codebook;
    const draft = (text: string) => ({ text, prev: "", model: "gpt-5.6-luna", modelName: "Luna", at: "2026-12-18T00:00:00.000Z", status: "waiting" as const });
    useStore.setState({ codebook: { ...cb,
      "small text": { ...cb["small text"], defDraft: draft("Text too small to read.") },
      zooming: { ...cb.zooming, defDraft: draft("Enlarging the view.") } } });
    expect(useStore.getState().acceptDefDrafts(["small text", "zooming", "tiny text"])).toBe(2);
    expect(useStore.getState().codebook["small text"].def).toBe("Text too small to read.");
    expect(useStore.getState().ledger.filter((d) => d.kind === "accept-definition")).toHaveLength(2);
    useStore.getState().undo();
    expect(useStore.getState().codebook["small text"].def).toBe("");
    expect(useStore.getState().ledger.every((d) => d.undone)).toBe(true);
  });
});
