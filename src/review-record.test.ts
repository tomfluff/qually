// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (C) 2026 Yotam Sechayk
// Wave 4 (review and record): merge proposals are study data (D3), a rejected
// pair is proposed by neither finder, and the bulk accepts (D8) are one undo
// step that re-checks what is still waiting.
import { describe, it, expect, beforeEach } from "vitest";
import { useStore } from "./state/store";
import { parseProject } from "./project";
import { pairKey, refusedPairs } from "./sweep";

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
    tabs: ["P01"], active: "P01", ledger: [], stretches: [], aiGrounds: {}, aiLog: [], aiFlags: {},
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
    // a landing whose every proposal was refused changed nothing, so it is no
    // undo step: one Ctrl+Z takes back the Reject, and the pair is proposable again
    useStore.getState().undo();
    expect(useStore.getState().mergeProposals).toHaveLength(1);
    useStore.getState().applyReconcilePlan([{ survivor: "small text", codes: ["small text", "tiny text"], rationale: "" }], [], false);
    expect(useStore.getState().codeClusters).toHaveLength(1);
  });

  it("a flip is its own undo step: Ctrl+Z takes back the flip, and only the flip", () => {
    useStore.getState().setMergeProposals([pair]);
    useStore.getState().flipMergeProposal(pairKey("tiny text", "small text"));
    expect(useStore.getState().mergeProposals[0].flipped).toBe(true);
    useStore.getState().undo();
    expect(useStore.getState().mergeProposals).toEqual([expect.objectContaining({ from: "tiny text", into: "small text" })]);
    expect(useStore.getState().mergeProposals[0].flipped).toBeFalsy();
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

  it("accept merges a candidate into its accepted twin, and takes thousands at once in linear time", () => {
    // the twin rule: the same span, code and proposer already accepted
    useStore.setState({ segments: [...useStore.getState().segments,
      { sid: 5, pid: "P01", start: 3, end: 3, code: "Zooming", notes: "", proposedBy: "AI: Luna", status: "accepted" }] });
    expect(useStore.getState().acceptCandidates([3])).toBe(1);
    expect(useStore.getState().segments.filter((s) => s.start === 3).map((s) => s.sid)).toEqual([5]);
    // each candidate used to scan every segment for its twin: 20,000 of them
    // took seconds of CPU
    const many = Array.from({ length: 20000 }, (_, i) => ({ sid: 100 + i, pid: "P01", start: i, end: i,
      code: "zooming", notes: "", proposedBy: "AI: Luna", status: "candidate" as const }));
    useStore.setState({ segments: many, undoStack: [] });
    const t0 = process.cpuUsage();
    expect(useStore.getState().acceptCandidates(many.map((s) => s.sid))).toBe(20000);
    const { user, system } = process.cpuUsage(t0);
    expect((user + system) / 1000).toBeLessThan(1000);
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

describe("wave 4 review fixes", () => {
  beforeEach(reset);
  const lines = () => useStore.getState().transcripts.P01.lines;

  it("a refused pair leaves only what this run proposed; a carried capsule stays", () => {
    const st = useStore.getState();
    st.setMergeProposals([{ from: "tiny text", into: "small text", rationale: "", tier: "duplicate" }]);
    st.rejectMergeProposal(pairKey("tiny text", "small text"));
    // a capsule made by hand after the rejection (it has a cid by now)
    useStore.getState().setCodeClusters([{ survivor: "small text", codes: ["small text", "tiny text"], rationale: "mine" }]);
    const carried = useStore.getState().codeClusters;
    const skipped = useStore.getState().applyReconcilePlan(carried, [], false, "ai", "m");
    expect(skipped).toEqual({ clusters: 0, actions: 0 });
    expect(useStore.getState().codeClusters.map((c) => c.rationale)).toEqual(["mine"]);
  });

  it("no two refused codes are merged through a third survivor", () => {
    const st = useStore.getState();
    st.setMergeProposals([{ from: "tiny text", into: "small text", rationale: "", tier: "duplicate" }]);
    st.rejectMergeProposal(pairKey("tiny text", "small text"));
    useStore.getState().applyReconcilePlan([{ survivor: "zooming", codes: ["zooming", "small text", "tiny text"], rationale: "" }], [], true, "ai", "m");
    expect(useStore.getState().codeClusters.map((c) => c.codes)).toEqual([["zooming", "small text"]]);
  });

  it("rejecting a Find duplicates pair trims the same pair from a pending capsule", () => {
    useStore.getState().setCodeClusters([{ survivor: "small text", codes: ["small text", "tiny text"], rationale: "" }]);
    useStore.getState().setMergeProposals([{ from: "tiny text", into: "small text", rationale: "", tier: "duplicate" }]);
    useStore.getState().rejectMergeProposal(pairKey("tiny text", "small text"));
    expect(useStore.getState().codeClusters).toEqual([]);
  });

  it("each mark keeps the model that proposed it, and its Reject row names that model", () => {
    const st = useStore.getState();
    st.addFlags("P01", { 2: [{ quote: "tiny", reason: "r", lens: "emotion" }] }, lines(), ["emotion"], { model: "m1" });
    st.addFlags("P01", { 2: [{ quote: "labels", reason: "r", lens: "process" }] }, lines(), ["process"], { model: "m2" });
    const spans = useStore.getState().aiFlags["P01:2"].spans;
    expect(spans.map((s) => s.model)).toEqual(["m1", "m2"]);
    useStore.getState().rejectMark("P01", 2, "emotion", "tiny");
    expect(useStore.getState().ledger.at(-1)).toMatchObject({ kind: "reject-mark", model: "m1" });
  });

  it("Ctrl+Z on a Reject puts back that mark only, keeps later marks, and stays in Assist", () => {
    useStore.setState({ active: "assist" });
    const st = useStore.getState();
    st.addFlags("P01", { 2: [{ quote: "tiny", reason: "r", lens: "emotion" }] }, lines(), ["emotion"]);
    useStore.getState().rejectMark("P01", 2, "emotion", "tiny");
    useStore.getState().addFlags("P01", { 2: [{ quote: "labels", reason: "r", lens: "process" }] }, lines(), ["process"]);
    useStore.getState().undo();
    const rec = useStore.getState().aiFlags["P01:2"];
    expect(rec.spans.map((s) => s.quote).sort()).toEqual(["labels", "tiny"]);
    expect(rec.lenses).toEqual(["emotion", "process"]);
    expect(rec.rejected ?? []).toEqual([]);
    expect(useStore.getState().active).toBe("assist");
    expect(useStore.getState().ledger.at(-1)!.undone).toBe(true);
    // and redo rejects it again
    useStore.getState().redo();
    expect(useStore.getState().aiFlags["P01:2"].spans.map((s) => s.quote)).toEqual(["labels"]);
    expect(useStore.getState().ledger.at(-1)!.undone).toBeFalsy();
  });
});

describe("a map shortcut's note (wave 5)", () => {
  beforeEach(reset);

  it("survives Ctrl+Z on an unrelated change made before it landed", () => {
    const st = useStore.getState();
    st.setCodeClusters([{ survivor: "small text", codes: ["small text", "tiny text"], rationale: "same" }]);
    const cid = useStore.getState().codeClusters[0].cid!;
    // an unrelated, undoable change, then the paid answer lands
    useStore.getState().setStatus(3, "accepted");
    useStore.getState().setClusterNote(cid, { against: "They differ.", againstWeak: false, againstCodes: ["small text", "tiny text"], againstModel: "gpt-5.6-luna" });
    useStore.getState().undo();
    expect(useStore.getState().segments.find((s) => s.sid === 3)!.status).toBe("candidate");
    expect(useStore.getState().codeClusters[0]).toMatchObject({ against: "They differ.", againstModel: "gpt-5.6-luna" });
    // undoing the capsule itself still removes it, note and all
    useStore.getState().undo();
    expect(useStore.getState().codeClusters).toEqual([]);
  });
});

describe("a map shortcut's note and a rename (wave 5 review)", () => {
  beforeEach(reset);

  it("undoing a rename leaves the note matching its capsule, not stale", () => {
    useStore.getState().setCodeClusters([{ survivor: "small text", codes: ["small text", "tiny text"], rationale: "" }]);
    const cid = useStore.getState().codeClusters[0].cid!;
    useStore.getState().setClusterNote(cid, { desc: "Text size.", descCodes: ["small text", "tiny text"], descAt: "2026-12-18T00:00:00.000Z" });
    useStore.getState().renameCode("tiny text", "wee text");
    useStore.getState().undo();
    const c = useStore.getState().codeClusters[0];
    expect(c.codes).toEqual(["small text", "tiny text"]);
    expect(c.descCodes).toEqual(["small text", "tiny text"]);
    expect(c.desc).toBe("Text size.");
  });
});

describe("final review fixes", () => {
  beforeEach(reset);
  const lines = () => useStore.getState().transcripts.P01.lines;

  it("a whole-codebook run whose every proposal was refused keeps what was pending", () => {
    const st = useStore.getState();
    st.setMergeProposals([{ from: "tiny text", into: "small text", rationale: "", tier: "duplicate" }]);
    st.rejectMergeProposal(pairKey("tiny text", "small text"));
    useStore.getState().setCodeClusters([{ survivor: "zooming", codes: ["zooming", "small text"], rationale: "pending" }]);
    const drop = useStore.getState().applyReconcilePlan(
      [{ survivor: "small text", codes: ["small text", "tiny text"], rationale: "" }], [], true, "ai", "m");
    expect(drop).toEqual({ clusters: 1, actions: 0 });
    expect(useStore.getState().codeClusters.map((c) => c.rationale)).toEqual(["pending"]);
  });

  it("a rename or rejection turned down on the plan is not proposed again, also after a save; another name is", () => {
    const land = (actions: Parameters<ReturnType<typeof useStore.getState>["applyReconcilePlan"]>[1]) => {
      const drop = useStore.getState().applyReconcilePlan([], actions, true, "ai", "m");
      return [useStore.getState().codePlan.map((a) => a.newName ?? a.code), drop && drop.actions];
    };
    const rename = { code: "zooming", action: "rename" as const, newName: "magnifying", rationale: "clearer" };
    const remove = { code: "tiny text", action: "remove" as const, rationale: "thin" };
    // the rows the plan's Reject writes
    useStore.getState().logDecision({ kind: "dismiss", codes: ["zooming"], source: "ai", why: "clearer", action: "rename", newName: "magnifying" });
    useStore.getState().logDecision({ kind: "dismiss", codes: ["tiny text"], source: "ai", why: "thin", action: "remove" });
    useStore.setState({ ledger: parseProject(useStore.getState().exportProject()).ledger });
    expect(land([rename, remove])).toEqual([[], 2]);
    expect(land([{ ...rename, newName: "enlarging" }, { ...remove, code: "small text" }])).toEqual([["enlarging", "small text"], 0]);
    // taken back with Ctrl+Z: proposable again
    useStore.setState({ codePlan: [], ledger: useStore.getState().ledger.map((d) => ({ ...d, undone: true })) });
    expect(land([rename, remove])).toEqual([["magnifying", "tiny text"], 0]);
  });

  it("a pair kept apart in Tell them apart is proposed by neither finder again, until Ctrl+Z", () => {
    const pair = [{ survivor: "small text", codes: ["small text", "tiny text"], rationale: "" }];
    useStore.getState().setMergeProposals([{ from: "tiny text", into: "small text", rationale: "", tier: "duplicate" }]);
    useStore.getState().defineBoth("small text", "tiny text", "one is print, one is screen", "ai", "m");
    expect(useStore.getState().mergeProposals).toEqual([]);
    expect(useStore.getState().applyReconcilePlan(pair, [], true, "ai", "m")).toMatchObject({ clusters: 1 });
    expect(useStore.getState().codeClusters).toEqual([]);
    expect(refusedPairs(useStore.getState().ledger).has(pairKey("tiny text", "small text"))).toBe(true); // what Find duplicates reads
    useStore.getState().undo();
    expect(useStore.getState().mergeProposals).toHaveLength(1);
    useStore.getState().applyReconcilePlan(pair, [], true, "ai", "m");
    expect(useStore.getState().codeClusters).toHaveLength(1);
  });

  it("a proposal from a run carries its date", () => {
    useStore.getState().applyReconcilePlan([{ survivor: "zooming", codes: ["zooming", "small text"], rationale: "" }], [], true, "ai", "m");
    expect(useStore.getState().codeClusters[0].at).toMatch(/^\d{4}-\d\d-\d\dT/);
  });

  it("undoing one of two rejected replacements of a quote keeps the other rejected", () => {
    const sub = (fix: string) => ({ 2: [{ quote: "labels", reason: "r", lens: "substitute", fix }] });
    useStore.getState().addFlags("P01", sub("[A]"), lines(), ["substitute"], { rescan: true });
    useStore.getState().rejectMark("P01", 2, "substitute", "labels");
    useStore.getState().addFlags("P01", sub("[B]"), lines(), ["substitute"], { rescan: true });
    useStore.getState().rejectMark("P01", 2, "substitute", "labels");
    useStore.getState().undo();
    const rec = useStore.getState().aiFlags["P01:2"];
    expect(rec.rejected).toEqual([{ lens: "substitute", quote: "labels", fix: "[A]" }]);
    expect(rec.spans.map((s) => s.fix)).toEqual(["[B]"]);
  });

  it("undoing a reject after a later replacement landed leaves one mark on the quote", () => {
    const sub = (fix: string) => ({ 2: [{ quote: "labels", reason: "r", lens: "substitute", fix }] });
    useStore.getState().addFlags("P01", sub("[A]"), lines(), ["substitute"], { rescan: true });
    useStore.getState().rejectMark("P01", 2, "substitute", "labels");
    useStore.getState().addFlags("P01", sub("[B]"), lines(), ["substitute"], { rescan: true });
    useStore.getState().undo();
    const rec = useStore.getState().aiFlags["P01:2"];
    expect(rec.spans.map((s) => s.fix)).toEqual(["[A]"]);
    expect(rec.rejected ?? []).toEqual([]);
  });

  it("a rename onto a name another code holds is counted stale, not landed", () => {
    const drop = useStore.getState().applyReconcilePlan([],
      [{ code: "zooming", action: "rename", newName: "Small Text", rationale: "" }], false, "ai", "m");
    expect(drop).toEqual({ clusters: 0, actions: 0, stale: 1 });
    expect(useStore.getState().codePlan).toEqual([]);
  });

  it("addFlags returns only the marks that landed, not a rejected one repeated", () => {
    const st = useStore.getState();
    st.addFlags("P01", { 2: [{ quote: "tiny", reason: "r", lens: "transcription" }] }, lines(), ["transcription"]);
    useStore.getState().rejectMark("P01", 2, "transcription", "tiny");
    const kept = useStore.getState().addFlags("P01", { 2: [
      { quote: "tiny", reason: "r", lens: "transcription" }, { quote: "labels", reason: "r", lens: "emotion" },
    ] }, lines(), ["transcription", "emotion"], { rescan: true });
    expect(kept.map((s) => s.quote)).toEqual(["labels"]);
  });
});
